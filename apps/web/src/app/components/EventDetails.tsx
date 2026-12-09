import { useState, useMemo, useEffect, useRef } from 'react'
import { LiveBadge } from '@/components/ui/LiveBadge'
import { isEventEnded, isEventLive } from '@/lib/event-status'
import { useParams, useNavigate } from 'react-router'
import { EventReactions } from '@/features/events/components/EventReactions'
import { EventComments } from '@/features/events/components/EventComments'
import {
  MapPin,
  Calendar,
  Loader2,
  Lock,
  Copy,
  Check,
  BadgeCheck,
  X,
  Briefcase,
  Users,
  Navigation,
  Shield,
  EyeOff,
  Ticket,
  Flag,
} from 'lucide-react'
import { ReportModal } from '@/components/shared/ReportModal'
import { canWithdrawMoney } from '@/lib/platform-compliance'
import { MapContainer, TileLayer, Marker } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import L from 'leaflet'
import { Button } from '@/components/ui/button'
import { SaveEventButton } from '@/components/ui/save-event-button'
import { TopBar } from '@/components/ui/TopBar'
import { useFeatureFlags, FLAG_KEYS } from '@/features/admin/useFeatureFlags'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { eventsApi } from '@/features/events/api'
import { Share08Icon, PencilEdit01Icon } from 'hugeicons-react'
import { chatApi } from '@/features/chat/api'
import { useAuthStore } from '@/stores/auth.store'
import { useUserProfile } from '@/features/users/UserProfileContext'
import { VerifiedBadge } from '@/components/ui/VerifiedBadge'
import { toast } from 'sonner'
import { format } from 'date-fns'
import { usersApi } from '@/features/users/api'

import { QRCodeSVG } from 'qrcode.react'
import { SafeImage } from '@/components/shared/SafeImage'
import { ContributeModal } from '@/components/shared/ContributeModal'
import { PoolManagementModal } from '@/components/shared/PoolManagementModal'
import { ShareModal } from '@/components/shared/ShareModal'
import { getEventParticipationMode } from '@/lib/utils'
import {
  computePoolStats,
  hasPaidParticipation,
  hasActivePool,
  resolveContributionAmount,
} from '@/lib/pool-contribution'
import { ManageEventView } from '@/app/components/ManageEventView'
import { hapticFeedback } from '@/lib/haptics'
import { useFavoritesStore } from '@/stores/favorites.store'
import { Carousel, CarouselContent, CarouselItem } from '@/app/components/ui/carousel'

import { JoinEventBottomSheet } from '@/app/components/JoinEventBottomSheet'
import { TicketPurchaseSheet } from '@/features/ticketing/components/TicketPurchaseSheet'
import { EventTicketingBlock } from '@/features/ticketing/components/EventTicketingBlock'
import { MyTicketModal } from '@/features/events/components/MyTicketModal'
import { hasRealTickets, hasAccessTicket, ticketingKeys } from '@/features/ticketing/api'
import { apiClient } from '@/lib/api-client'
import { JoinPendingScreen } from '@/app/components/JoinPendingScreen'

import { dateLocale } from '@/lib/locale'
import { useTranslation } from 'react-i18next'
import { eventCategoryLabel } from '@/lib/event-categories'
import { CharitySupervisionBadge } from '@/features/charities/components/CharitySupervisionBadge'
const CustomShareIcon = () => (
  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M10.8333 7.0835H11.25V3.91379C11.25 3.5933 11.5098 3.3335 11.8302 3.3335C11.9917 3.3335 12.1457 3.40068 12.2555 3.51893L17.2165 8.8615C17.3987 9.05775 17.5 9.31566 17.5 9.5835C17.5 9.85133 17.3987 10.1092 17.2165 10.3055L12.2555 15.6481C12.1457 15.7663 11.9917 15.8335 11.8302 15.8335C11.5098 15.8335 11.25 15.5737 11.25 15.2532V12.0835C6.62129 12.0835 4.1224 15.4303 3.49332 16.4041C3.38948 16.5648 3.21428 16.6668 3.02292 16.6668C2.73412 16.6668 2.5 16.4327 2.5 16.1439V15.4168C2.5 10.8145 6.23096 7.0835 10.8333 7.0835Z" stroke="#56514F" strokeWidth="1.25" strokeLinejoin="round"/>
  </svg>
)

const CustomChatIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg" className="w-[18px] h-[18px] shrink-0">
    <path d="M5.20833 5.625H12.7083M5.20833 8.95833H9.79167M0.625 7.29167C0.625 6.64934 0.636217 6.02233 0.657575 5.41692C0.72735 3.43903 0.762242 2.45007 1.56672 1.63954C2.37121 0.829008 3.38808 0.7855 5.42183 0.698492C6.53764 0.65075 7.72575 0.625 8.95833 0.625C10.1909 0.625 11.379 0.65075 12.4948 0.698492C14.5286 0.7855 15.5455 0.829008 16.3499 1.63954C17.1544 2.45007 17.1893 3.43903 17.2591 5.41692C17.2804 6.02233 17.2917 6.64934 17.2917 7.29167C17.2917 7.934 17.2804 8.561 17.2591 9.16642C17.1893 11.1443 17.1544 12.1333 16.3499 12.9438C15.5455 13.7543 14.5286 13.7978 12.4948 13.8848C11.8832 13.911 11.2498 13.9306 10.5994 13.9429C9.98183 13.9546 9.673 13.9605 9.40167 14.0638C9.13033 14.1672 8.90208 14.3629 8.44542 14.7544L6.62919 16.3118C6.51894 16.4063 6.37849 16.4583 6.23326 16.4583C5.89732 16.4583 5.625 16.186 5.625 15.8501V13.8932C5.55702 13.8905 5.48929 13.8878 5.42182 13.8848C3.38807 13.7978 2.37121 13.7543 1.56672 12.9437C0.762242 12.1332 0.72735 11.1443 0.657575 9.16642C0.636217 8.561 0.625 7.934 0.625 7.29167Z" stroke="white" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
)

const customMarkerIcon = new L.Icon({
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41]
});

interface EventDetailsProps {
  onBack?: () => void
}

// ─── Skeleton: shown while event data is loading ──────────────────────────────
function EventDetailsSkeleton() {
  return (
    <div className="w-full h-full flex flex-col bg-[#f5f5f5] dark:bg-[#0a0a0b] overflow-hidden">
      {/* Cover image skeleton */}
      <div className="relative w-full" style={{ paddingTop: '56%' }}>
        <div className="absolute inset-0 bg-gray-200 dark:bg-gray-800 animate-pulse" />
        {/* Back button placeholder */}
        <div className="absolute top-4 left-4 w-9 h-9 rounded-full bg-white/30 dark:bg-black/30 animate-pulse" />
      </div>

      {/* Content */}
      <div className="flex-1 bg-white dark:bg-[#111112] rounded-t-2xl -mt-4 px-4 pt-4 pb-6 space-y-4">
        {/* Badge / category */}
        <div className="flex gap-2">
          <div className="h-5 w-20 rounded-full bg-gray-200 dark:bg-gray-700 animate-pulse" />
          <div className="h-5 w-16 rounded-full bg-gray-200 dark:bg-gray-700 animate-pulse" />
        </div>

        {/* Title */}
        <div className="space-y-2">
          <div className="h-6 w-3/4 rounded-lg bg-gray-200 dark:bg-gray-700 animate-pulse" />
          <div className="h-6 w-1/2 rounded-lg bg-gray-200 dark:bg-gray-700 animate-pulse" />
        </div>

        {/* Date & location */}
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <div className="w-4 h-4 rounded bg-gray-200 dark:bg-gray-700 animate-pulse" />
            <div className="h-4 w-40 rounded bg-gray-200 dark:bg-gray-700 animate-pulse" />
          </div>
          <div className="flex items-center gap-2">
            <div className="w-4 h-4 rounded bg-gray-200 dark:bg-gray-700 animate-pulse" />
            <div className="h-4 w-52 rounded bg-gray-200 dark:bg-gray-700 animate-pulse" />
          </div>
        </div>

        {/* Participants avatars row */}
        <div className="flex items-center gap-2">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="w-8 h-8 rounded-full bg-gray-200 dark:bg-gray-700 animate-pulse" />
          ))}
          <div className="h-4 w-24 rounded bg-gray-200 dark:bg-gray-700 animate-pulse ml-1" />
        </div>

        {/* Description lines */}
        <div className="space-y-2 pt-1">
          <div className="h-3.5 w-full rounded bg-gray-200 dark:bg-gray-700 animate-pulse" />
          <div className="h-3.5 w-5/6 rounded bg-gray-200 dark:bg-gray-700 animate-pulse" />
          <div className="h-3.5 w-4/6 rounded bg-gray-200 dark:bg-gray-700 animate-pulse" />
        </div>

        {/* Map placeholder */}
        <div className="w-full h-36 rounded-xl bg-gray-200 dark:bg-gray-700 animate-pulse" />
      </div>

      {/* Bottom action bar */}
      <div className="bg-white dark:bg-[#111112] px-4 pt-2 pb-6 border-t border-gray-100 dark:border-gray-800">
        <div className="h-12 w-full rounded-full bg-gray-200 dark:bg-gray-700 animate-pulse" />
      </div>
    </div>
  )
}

export function EventDetails({ onBack }: EventDetailsProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const handleBack = () => {
    if (onBack) return onBack();
    if (window.history.state && window.history.state.idx > 0) {
      navigate(-1);
    } else {
      navigate('/');
    }
  };
  const { id } = useParams<{ id: string }>()
  const qc = useQueryClient()
  const user = useAuthStore((s) => s.user)
  const hasHydrated = useAuthStore((s) => s._hasHydrated)
  const { openUserProfile } = useUserProfile()
  // Signalement de l'événement (aucun point d'entrée avant)
  const [showReportEvent, setShowReportEvent] = useState(false)
  const reportEventMut = useMutation({
    mutationFn: (reason: string) => eventsApi.report(id!, { reason, source: 'EVENT' }),
    onSuccess: () => { setShowReportEvent(false); toast.success(t('eventDetails.reportSent')) },
    onError: () => toast.error(t('eventDetails.reportError')),
  })
  const [showJoinModal, setShowJoinModal] = useState(false)
  // Billetterie multi-tarifs : achat (catégories + quantités) et « Mes billets »
  const [showTicketPurchase, setShowTicketPurchase] = useState(false)
  const [showMyTickets, setShowMyTickets] = useState(false)
  const [showContributeModal, setShowContributeModal] = useState(false)
  const [showQRModal, setShowQRModal] = useState(false)
  const [codeCopied, setCodeCopied] = useState(false)
  const [isDescriptionExpanded, setIsDescriptionExpanded] = useState(false)
  const [showParticipantsModal, setShowParticipantsModal] = useState(false)
  const [showContributionsModal, setShowContributionsModal] = useState(false)
  const [showPendingModal, setShowPendingModal] = useState(false)
  const [showInviteModal, setShowInviteModal] = useState(false)
  const [showReleaseModal, setShowReleaseModal] = useState(false)
  const [showPoolManagementModal, setShowPoolManagementModal] = useState(false)
  const [showRefundModal, setShowRefundModal] = useState(false)
  const [refundReason, setRefundReason] = useState('')

  const { isFavorite, addFavorite, removeFavorite } = useFavoritesStore()
  const favorite = isFavorite(id || '')

  // Query events
  const { data: event, isLoading, error } = useQuery({
    queryKey: ['events', id],
    queryFn: () => eventsApi.getById(id!).then((r) => r.data),
    enabled: !!id,
    refetchOnWindowFocus: true,
    staleTime: 5_000,
    initialData: () => {
      // SÉCURITÉ : l'affichage immédiat depuis un cache (fil, carte, activité) ne porte JAMAIS le code
      // d'accès ; seul GET /events/:id le délivre, après contrôle d'accès côté serveur.
      const withoutCode = (e: any) => (e ? { ...e, joinCode: undefined } : undefined);

      // 1. Chercher dans le feed public
      const feedData = qc.getQueryData<any>(['feed']);
      const inFeed = feedData?.pages?.flatMap((p: any) => p.data)?.find((e: any) => e.id === id);
      if (inFeed) return withoutCode(inFeed);

      // 2. Chercher dans la map
      const mapData = qc.getQueryData<any>(['events-map']);
      const inMap = mapData?.find((e: any) => e.id === id);
      if (inMap) return withoutCode(inMap);

      // 3. Chercher dans l'activité de l'utilisateur (My Events)
      const activityData = qc.getQueryData<any>(['users', 'activity', user?.id]);
      if (activityData) {
        const inJoined = activityData.joinedEvents?.find((e: any) => e.id === id);
        if (inJoined) return withoutCode(inJoined);
        const inCreated = activityData.createdEvents?.find((e: any) => e.id === id);
        if (inCreated) return withoutCode(inCreated);
        const inPast = activityData.pastEvents?.find((e: any) => e.id === id);
        if (inPast) return withoutCode(inPast);
      }

      return undefined;
    },
    // Données du cache affichées tout de suite, mais rechargées immédiatement (droits à jour)
    initialDataUpdatedAt: 0
  })

  const { data: payoutStatus } = useQuery({
    queryKey: ['events', id, 'payout', 'status'],
    queryFn: async () => {
      const res = await eventsApi.getPayoutStatus(id!)
      return res.data
    },
    enabled: !!id && !!event && (event.status === 'COMPLETED' || new Date() > new Date(event.endAt))
  })



  // Fetch the current user's booking to know if they already joined
  const { data: myBookingData, isLoading: bookingLoading } = useQuery({
    queryKey: ['events', id, 'my-booking'],
    queryFn: async () => {
      try {
        const res = await eventsApi.getMyBooking(id!)
        return res.data
      } catch {
        return null
      }
    },
    enabled: !!id && !!user,
    retry: false,
    refetchInterval: (query) => {
      // Poll every 5 seconds if booking is PENDING
      return query.state.data?.status === 'PENDING' ? 5000 : false
    }
  })

  // Paiement FedaPay en attente pour cet événement (fenêtre fermée avant l'approbation, app
  // quittée, webhook en retard) : vérifié en arrière-plan à l'ouverture de la fiche. Si la
  // commande a été payée, billets + e-mail sont émis côté serveur et l'écran se met à jour.
  const syncedPendingRef = useRef<string | null>(null)
  useEffect(() => {
    if (!id || !user || syncedPendingRef.current === id) return
    if (myBookingData?.status === 'CONFIRMED' && !event?.ticketingEnabled) return
    syncedPendingRef.current = id
    apiClient.post('/payments/sync-pending', { eventId: id })
      .then(({ data }) => {
        if (data?.processed > 0) {
          qc.invalidateQueries({ queryKey: ['events', id] })
          qc.invalidateQueries({ queryKey: ['events', id, 'my-booking'] })
          qc.invalidateQueries({ queryKey: ticketingKeys.myTickets(id) })
          qc.invalidateQueries({ queryKey: ticketingKeys.publicTiers(id) })
          toast.success(t('ticketing.purchase.recovered'))
        }
      })
      .catch(() => { /* silencieux : le serveur rattrape aussi automatiquement (cron) */ })
  }, [id, user, myBookingData?.status, event?.ticketingEnabled, qc, t])

  // Fetch attendees when modal is open
  const { data: attendeesData, isLoading: attendeesLoading } = useQuery({
    queryKey: ['events', id, 'attendees'],
    queryFn: () => eventsApi.getAttendees(id!).then(r => r.data),
    enabled: !!id,
  })



  // Fetch pending bookings for organizer
  const isCreator = user?.id === event?.creatorId
  const isCoHost = user?.id ? event?.coHostIds?.includes(user.id) : false
  const isOrganizer = isCreator || isCoHost
  const coverInputRef = useRef<HTMLInputElement>(null)
  const [isUploadingCover, setIsUploadingCover] = useState(false)

  const handleCoverUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !event?.id) return
    setIsUploadingCover(true)
    try {
      const res = await eventsApi.uploadCover(file)
      const uploadedUrl = res.data.url
      await eventsApi.update(event.id, {
        coverUrl: uploadedUrl,
        mediaUrls: event.mediaUrls?.length ? [uploadedUrl, ...event.mediaUrls.filter((u: string) => u !== uploadedUrl)] : [uploadedUrl]
      })
      qc.invalidateQueries({ queryKey: ['events'] })
      qc.invalidateQueries({ queryKey: ['events', event.id] })
      toast.success(t('eventDetails.toasts.photoAdded'))
    } catch (err: any) {
      toast.error(err?.response?.data?.error || err.message || t('eventDetails.toasts.photoError'))
    } finally {
      setIsUploadingCover(false)
      if (e.target) e.target.value = ''
    }
  }
  const { data: pendingBookingsData, refetch: refetchPending } = useQuery({
    queryKey: ['events', id, 'pending-bookings'],
    queryFn: () => eventsApi.getPendingBookings(id!).then(r => r.data),
    enabled: !!id && isOrganizer && showPendingModal,
  })

  const { isEnabled } = useFeatureFlags()

  const isPendingParticipant = !!myBookingData && myBookingData.status === 'PENDING'
  const isApprovedParticipant = !!myBookingData && myBookingData.status === 'APPROVED' // Approved but payment pending
  // CANCELLED + leftAt = l'utilisateur est parti de lui-même (ou a retiré sa demande) : ce n'est pas un
  // refus → il revoit le bouton « Rejoindre » / « Demander à rejoindre » (gratuit = aucun paiement).
  const hasLeftVoluntarily = !!myBookingData && myBookingData.status === 'CANCELLED' && !!myBookingData.leftAt
  const isRejectedParticipant = !!myBookingData && !hasLeftVoluntarily && (myBookingData.status === 'REJECTED' || myBookingData.status === 'CANCELLED')
  // hasJoined = only CONFIRMED bookings (not just APPROVED) OR creator
  const hasJoined = (!!myBookingData && myBookingData.status === 'CONFIRMED') || isCreator
  
  // Si événement payant avec approbation, l'utilisateur est CONFIRMED mais n'a pas encore payé
  const hasPaidForEvent = isCreator || event?.price === 0 || (myBookingData && myBookingData.totalPaid >= event?.price)
  const isApprovedButUnpaid = isApprovedParticipant // APPROVED (not yet CONFIRMED via payment)

  // Participant confirmé (et à jour de paiement) ou organisateur → vue de gestion.
  // Calculé pendant le rendu : tant que la redirection n'a pas pris effet, on affiche le
  // skeleton (voir plus bas) au lieu de peindre la vue publique (« Rejoindre » / billets).
  const shouldRedirectToManage = !!user && !!event && event.status !== 'DRAFT'
    && ((hasJoined && hasPaidForEvent) || isOrganizer)

  useEffect(() => {
    if (shouldRedirectToManage) {
      navigate(`/events/${id}/manage`, { replace: true })
    }
  }, [shouldRedirectToManage, id, navigate])


  const joinMutation = useMutation({
    mutationFn: () => eventsApi.join(id!),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['events', id] })
      qc.invalidateQueries({ queryKey: ['events', id, 'my-booking'] })
      if (event?.requiresApproval) {
        setShowJoinModal(false)
        toast.success(t('eventDetails.toasts.requestSent'))
      } else {
        navigate(`/events/${id}/success`)
      }
    },
    onError: (err: any) => {
      const errCode = err?.response?.data?.error
      if (errCode === 'Already joined') {
        qc.invalidateQueries({ queryKey: ['events', id, 'my-booking'] })
        toast.info(t('eventDetails.toasts.alreadyJoined'))
      } else if (errCode === 'PAYMENT_REQUIRED') {
        navigate(`/events/${id}/pay`)
      } else {
        toast.error(err?.response?.data?.message || t('eventDetails.toasts.joinError'))
      }
    },
  })


  const refundMutation = useMutation({
    mutationFn: (reason: string) => eventsApi.requestRefund(id!, reason),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['events', id] })
      qc.invalidateQueries({ queryKey: ['events', id, 'my-booking'] })
      setShowRefundModal(false)
      toast.success(t('eventDetails.toasts.refundSent'))
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.error || t('eventDetails.toasts.refundError'))
    }
  })

  const releasePoolMutation = useMutation({
    mutationFn: () => eventsApi.releasePool(id!),
    onSuccess: (res: any) => {
      qc.invalidateQueries({ queryKey: ['events', id] })
      toast.success(res.data?.message || t('eventDetails.toasts.releaseRequested'))
      setShowReleaseModal(false)
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.error || t('eventDetails.toasts.releaseError'))
    }
  })

  const approvePayoutMutation = useMutation({
    mutationFn: () => eventsApi.approvePayout(id!),
    onSuccess: (res: any) => {
      qc.invalidateQueries({ queryKey: ['events', id] })
      toast.success(res.data?.message || t('eventDetails.toasts.approvalSaved'))
      setShowPoolManagementModal(false)
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.error || t('eventDetails.toasts.approvalError'))
    }
  })

  const handleJoin = async () => {
    hapticFeedback.impact()
    if (!user) {
      toast.error(t('eventDetails.toasts.loginToJoin'))
      navigate('/login')
      return
    }
    if (hasJoined) {
      goToChat()
      return
    }
    if (event?.ticketingEnabled) {
      setShowTicketPurchase(true)
      return
    }
    if (hasPool) {
      navigate(`/events/${id}/pay?type=contribution`)
      return
    }
    if (event?.price && event.price > 0 && !event?.requiresApproval) {
      navigate(`/events/${id}/pay?amount=${event.price}&type=participation`)
      return
    }
    setShowJoinModal(true)
  }



  // Pre-fetch event conversation to make "Accéder au chat" instant
  const { data: eventConvData } = useQuery({
    queryKey: ['event-conv', id],
    queryFn: () => chatApi.getEventConversation(id!),
    enabled: !!id && !!user && hasJoined,
    staleTime: 5 * 60 * 1000, // 5 min cache
    retry: false,
  });

  const [goingToChat, setGoingToChat] = useState(false);
  const goToChat = async () => {
    if (!event) return;
    // Use cached conversation id if available → instant navigation
    if (eventConvData?.id) {
      navigate(`/chat/${eventConvData.id}`);
      return;
    }
    setGoingToChat(true);
    try {
      const conv = await chatApi.getEventConversation(id!);
      navigate(`/chat/${conv.id}`);
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 403) {
        toast.info(t('eventDetails.toasts.joinToChat'));
      } else if (status === 404) {
        toast.info(t('eventDetails.toasts.noChat'));
      } else {
        navigate('/messages');
      }
    } finally {
      setGoingToChat(false);
    }
  }
  const handleConfirmContribute = (amount: number) => {
    if (!event) return
    const resolved = resolveContributionAmount(event, amount)
    if ('error' in resolved) {
      toast.error(resolved.error)
      return
    }
    setShowContributeModal(false)
    navigate(`/events/${id}/pay?amount=${resolved.amount}&type=contribution`)
  }
  const handleShare = async () => {
    if (!event) return;
    hapticFeedback.impact();
    const requiresApproval = Boolean(event.requiresApproval);
    if ((event.isPrivate || requiresApproval) && !hasJoined && !isOrganizer) {
      toast.info(requiresApproval
        ? t('eventDetails.toasts.shareNeedsApproval')
        : t('eventDetails.toasts.shareNeedsJoin'));
      return;
    }
    setShowInviteModal(true);
  };

  const handleFavorite = () => {
    if (!event) return;
    hapticFeedback.impact();
    if (favorite) {
      removeFavorite(event.id);
      toast.success(t('eventDetails.toasts.favRemoved'));
    } else {
      addFavorite(event);
      toast.success(t('eventDetails.toasts.favAdded'));
    }
  };

  // ─── useMemo hooks — MUST be before any early return ────────────────────────
  // React requires the same number of hooks to be called on every render.
  // Any hook placed after a conditional return would be skipped on slow devices
  // (e.g. while isLoading=true) causing Error #310 on the next re-render.
  const delegationsMap = useMemo(() => {
    const map: Record<string, any[]> = {}
    const list = Array.isArray(attendeesData) ? attendeesData : (attendeesData?.data || [])
    list.forEach((b: any) => {
      if (b.delegatedToId && b.poolValidationStatus === 'DELEGATED') {
        if (!map[b.delegatedToId]) map[b.delegatedToId] = []
        map[b.delegatedToId].push(b)
      }
    })
    return map
  }, [attendeesData])

  // ─── Loading / Error states ───────────────────────────────────────────────

  // ─── Wait for auth store hydration ─────────────────────────────────────────
  // Without this, Zustand rehydrates from localStorage AFTER first render,
  // causing user to flip null→defined mid-render which can crash hooks order (#310)
  if (!hasHydrated) {
    return (
      <EventDetailsSkeleton />
    )
  }

  // Sans attendre la réservation, un participant déjà inscrit verrait brièvement la vue
  // non-participant avant la bascule vers /manage (flash). Idem pendant la redirection.
  if (isLoading || (user && bookingLoading) || shouldRedirectToManage) {
    return <EventDetailsSkeleton />
  }

  if (error || !event) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center bg-background-white px-8 text-center">
        <p className="text-text-secondary mb-200"><span>{t('eventDetails.notFound')}</span></p>
        <button
          onClick={onBack}
          className="px-5 py-2.5 bg-action-primary active:bg-action-primary-hover text-white rounded-full text-sm font-semibold"
        >
          <span>{t('common.back')}</span>
        </button>
      </div>
    )
  }

  // ─── Derived data ─────────────────────────────────────────────────────────

  const parseSafeDate = (dateStr: any): Date => {
    if (!dateStr) return new Date();
    const d = new Date(dateStr);
    if (!isNaN(d.getTime())) return d;
    if (typeof dateStr === 'string') {
      const fixedStr = dateStr.replace(' ', 'T');
      const d2 = new Date(fixedStr);
      if (!isNaN(d2.getTime())) return d2;
    }
    return new Date();
  };

  const startDate = parseSafeDate(event.startAt)
  const endDate = parseSafeDate(event.endAt)

  let formattedDate = t('common.dateUnknown')
  let formattedStart = "--:--"
  let formattedEnd = "--:--"

  try {
    if (event.startAt) {
      formattedDate = format(startDate, "EEE, d MMMM yyyy", { locale: dateLocale() })
      formattedStart = format(startDate, "HH:mm", { locale: dateLocale() })
    }
    if (event.endAt) {
      formattedEnd = format(endDate, "HH:mm", { locale: dateLocale() })
    }
  } catch (err) {
    console.error("Error formatting date in EventDetails:", err)
  }

  const attendeeCount = event._count?.bookings ?? event.currentAttendees ?? 0
  const maxAttendees = event.maxAttendees
  const isFull = maxAttendees != null && maxAttendees > 0 && attendeeCount >= maxAttendees
  // Terminé selon la fin effective (sans heure de fin : à minuit) ou clôture par l'organisateur
  const isEventFinished = isEventEnded(event)
  const deadline = event?.registrationDeadline || event?.startAt || event?.date
  const isPastDeadline = deadline ? parseSafeDate(deadline) < new Date() : false

  const organizerName = event.creator?.profile?.displayName || t('common.organizer')
  const organizerAvatar = event.creator?.profile?.avatarUrl

  const coverUrl = event.coverUrl || null

  const amountToPay = event.price || 0
  const hasPool = hasActivePool(event)
  const { budget: cagnoteBudget, collected: cagnoteCollected, remaining: cagnoteRemaining, progress: cagnoteProgress } = computePoolStats(event)
  const participationPaid = hasPaidParticipation(event, myBookingData ?? null)
  const minPoolAmount = event.poolMinAmount || event.poolTarget

  const displayedAttendees = attendeesData?.data?.slice(0, 4) || []
  const extraCount = Math.max(0, attendeeCount - 4)

  const myDelegatedBookings = delegationsMap[user?.id || ''] || []
  
  const myBooking = Array.isArray(attendeesData) ? attendeesData.find((b: any) => b.userId === user?.id) : attendeesData?.data?.find((b: any) => b.userId === user?.id);
  const isNegligentValidator = myDelegatedBookings.length > 0 && myBooking?.poolValidationStatus === 'PENDING' && event?.poolClosedAt;

  const myAvailableAmount = myBooking?.remainingAmount ?? 0;
  const isValidatorForActiveDelegator = myDelegatedBookings.some((b: any) => (b.remainingAmount ?? 0) > 0);
  const canValidateOrDelegate = myAvailableAmount > 0 || isValidatorForActiveDelegator;

  if (isCreator && event.status === 'DRAFT') {
    return (
      <ManageEventView
        event={event}
        organizerName={organizerName}
        organizerAvatar={organizerAvatar}
        formattedDate={formattedDate}
        formattedStart={formattedStart}
        formattedEnd={formattedEnd}
        onBack={handleBack}
      />
    )
  }

  return (
    <>
      <div className="relative w-full h-full bg-[var(--color-background-primary)] flex flex-col font-poppins overflow-hidden">

        {/* Header */}
        <TopBar
          title={t('eventDetails.title')}
          onBack={handleBack}
          containerClassName="flex-shrink-0 bg-[var(--color-background-primary)] z-10 pt-safe-4 pt-4 shadow-sm"
          rightAction={
            <>
              {isOrganizer && endDate > new Date() && (
                <button 
                  onClick={() => navigate('/events/create', { state: { editEventId: event.id, eventData: event } })}
                  className="w-9 h-9 flex items-center justify-center active:scale-95 transition-transform text-[#FF7A00]"
                >
                  <PencilEdit01Icon className="w-5 h-5" strokeWidth={2} />
                </button>
              )}
              <button onClick={handleShare} className="w-9 h-9 flex items-center justify-center active:scale-95 transition-transform text-[var(--color-icon-secondary)]">
                <Share08Icon className="w-5 h-5" strokeWidth={1.8} />
              </button>
              <SaveEventButton saved={favorite} onClick={handleFavorite} className="w-9 h-9" />
              {!isOrganizer && !!user && (
                <button
                  onClick={() => setShowReportEvent(true)}
                  aria-label={t('eventDetails.reportEvent')}
                  title={t('eventDetails.reportEvent')}
                  className="w-9 h-9 flex items-center justify-center active:scale-95 transition-transform text-[var(--color-icon-secondary)]"
                >
                  <Flag className="w-[18px] h-[18px]" strokeWidth={1.8} />
                </button>
              )}
            </>
          }
        />

        {/* Scrollable content */}
        <div className="flex-1 overflow-y-auto pb-28" style={{ scrollbarWidth: 'none' }}>

          {/* Cover Image & Title block wrapper to align them properly */}
          <div className="flex flex-col gap-3">
            {/* Cover Image */}
            <div className="min-h-[200px] w-full bg-[var(--color-background-secondary)] relative mb-4 flex items-center justify-center">
              {event?.mediaUrls && event.mediaUrls.length > 0 ? (
                <Carousel className="w-full h-full absolute inset-0">
                  <CarouselContent className="h-full">
                    {event.mediaUrls.map((url: string, idx: number) => (
                      <CarouselItem key={idx} className="h-full pl-0">
                        <SafeImage src={url} alt={`${event.title} - image ${idx + 1}`} className="w-full h-full object-cover" />
                      </CarouselItem>
                    ))}
                  </CarouselContent>
                </Carousel>
              ) : coverUrl ? (
                <SafeImage src={coverUrl} alt={event.title} className="w-full h-full object-cover absolute inset-0" />
              ) : (
                <div
                  onClick={() => isOrganizer && coverInputRef.current?.click()}
                  className={`flex flex-col items-center justify-center text-[var(--color-icon-muted)] w-full h-full ${
                    isOrganizer ? 'cursor-pointer hover:bg-black/5 dark:hover:bg-white/5 transition-colors' : ''
                  }`}
                  title={isOrganizer ? t('eventDetails.addPhoto') : undefined}
                >
                  <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={handleCoverUpload}
                  />
                  {isUploadingCover ? (
                    <Loader2 className="w-8 h-8 text-[var(--brand-orange-500)] animate-spin" />
                  ) : (
                    <>
                      <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
                      {isOrganizer && (
                        <span className="text-[12px] font-medium text-[var(--brand-orange-500)] mt-2">
                          <span>{`+ ${t('eventDetails.addPhoto')}`}</span>
                        </span>
                      )}
                    </>
                  )}
                </div>
              )}
              {/* Badge superposé en bas à gauche */}
              {event.category && (
                <div className="absolute -bottom-3 left-4">
                  <span
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold text-white bg-[var(--brand-orange-500)] shadow-sm"
                  >
                    <span className="text-[12px]">
                      {event.category.toLowerCase().includes('concert') || event.category.toLowerCase().includes('musique') ? '🎵' :
                       event.category.toLowerCase().includes('sport') ? '⚽' :
                       event.category.toLowerCase().includes('art') ? '🎨' :
                       event.category.toLowerCase().includes('soirée') || event.category.toLowerCase().includes('fête') || event.category.toLowerCase().includes('fete') || event.category.toLowerCase().includes('nightlife') ? '🥳' :
                       event.category.toLowerCase().includes('gastro') || event.category.toLowerCase().includes('food') ? '🍽️' :
                       '✨'}
                    </span>
                    <span>{eventCategoryLabel(t, event.category)}</span>
                  </span>
                </div>
              )}
            </div>
            
            <div className="px-4">

            {/* Title & Badges */}
            <div>
              {isEventLive(event) && <LiveBadge className="mb-2" />}
              <h1 className="text-[20px] font-semibold font-poppins text-[#1B1818] leading-tight mb-2">{event.title}</h1>
              {/* Cagnotte solidaire : supervisée par une ONG partenaire certifiée */}
              {event.isCharityPool && event.charityOrg?.kycStatus === 'VERIFIED' && <CharitySupervisionBadge org={event.charityOrg} />}
              <div className="flex flex-wrap gap-2 mb-4">
                {event.genderRestriction === 'FEMALE' && (
                  <span className="inline-flex items-center px-2 py-1 rounded-md text-[11px] font-semibold bg-pink-100 text-pink-700">
                    <span>{`♀️ ${t('createEvent.gender.FEMALE')}`}</span>
                  </span>
                )}
                {event.genderRestriction === 'MALE' && (
                  <span className="inline-flex items-center px-2 py-1 rounded-md text-[11px] font-semibold bg-blue-100 text-blue-700">
                    <span>{`♂️ ${t('createEvent.gender.MALE')}`}</span>
                  </span>
                )}
                {event.isPrivate && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-gray-900 text-white dark:bg-white dark:text-gray-900 shadow-sm">
                    <Lock className="w-3 h-3 text-[var(--brand-orange-500)]" />
                    <span>{t('eventDetails.privateBadge')}</span>
                  </span>
                )}
              </div>
            </div>

            {/* Location & Date */}
            <div className="flex flex-col gap-1">
              <div className="flex items-start gap-3">
                <MapPin className="w-[18px] h-[18px] text-[var(--color-text-secondary)] shrink-0 mt-0.5" />
                <p className="text-[14px] font-normal font-inter text-[var(--color-text-secondary)] leading-snug">
                  {event.address ? <>{event.address}<br/>{event.city}</> : (event.city || t('eventDetails.placeUnknown'))}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <Calendar className="w-[18px] h-[18px] text-[var(--color-text-secondary)] shrink-0" />
                <p className="text-[14px] font-normal font-inter text-[var(--color-text-secondary)] capitalize leading-snug">
                  <span>{t('eventDetails.dateRange', { date: formattedDate, start: formattedStart, end: formattedEnd })}</span>
                </p>
              </div>
            </div>
          </div>

          <div className="px-4">
            <EventReactions eventId={event.id} />
          </div>

          <div className="px-4 pb-6 space-y-[20px] mt-4">

            {/* S'y rendre — Navigation (masquable via feature flag) */}
            {isEnabled(FLAG_KEYS.EVENT_TRANSPORT_CARD) && (event.latitude && event.longitude) && (() => {
              const lat = event.latitude as number;
              const lng = event.longitude as number;

              const openNavigation = () => {
                const label = encodeURIComponent(event.title || t('common.event'));
                const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
                if (isIOS) {
                  // Essayer Apple Maps, puis fallback Google Maps
                  window.open(`maps://maps.apple.com/?daddr=${lat},${lng}&dirflg=d`, '_blank');
                } else {
                  window.open(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&destination_place_id=${label}`, '_blank');
                }
              };

              return (
                <div>
                  <div className="flex items-center justify-between mb-[10px]">
                    <h2 className="text-[16px] font-semibold font-poppins text-[var(--color-text-primary)]">S'y rendre</h2>
                    <button
                      onClick={openNavigation}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--brand-orange-500)] text-white text-[12px] font-semibold active:scale-95 transition-transform shadow-sm"
                    >
                      <Navigation className="w-3.5 h-3.5" />
                      <span>{t('eventDetails.directions')}</span>
                    </button>
                  </div>
                  <div className="rounded-[14px] overflow-hidden border border-[var(--border-default)] h-[160px] relative">
                    <MapContainer
                      center={[lat, lng]}
                      zoom={15}
                      scrollWheelZoom={false}
                      dragging={false}
                      zoomControl={false}
                      doubleClickZoom={false}
                      style={{ height: '100%', width: '100%' }}
                      attributionControl={false}
                    >
                      <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
                      <Marker position={[lat, lng]} icon={customMarkerIcon} />
                    </MapContainer>
                    {/* Overlay cliquable pour ouvrir la nav */}
                    <div
                      className="absolute inset-0 z-[400] cursor-pointer"
                      onClick={openNavigation}
                    />
                  </div>
                  {event.address && (
                    <p className="text-[12px] text-[var(--color-text-secondary)] mt-2 text-center">
                      {event.address}{event.city ? `, ${event.city}` : ''}
                    </p>
                  )}
                </div>
              );
            })()}

            {/* À propos */}
            {event.description && (
              <div>
                <h2 className="text-[16px] font-semibold font-poppins text-[var(--color-text-primary)] mb-[8px]"><span>{t('common.about')}</span></h2>
                <p className="selectable-text text-[14px] font-normal font-inter text-[var(--color-text-secondary)] leading-relaxed break-words whitespace-pre-wrap">
                  {isDescriptionExpanded
                    ? event.description
                    : event.description.length > 120
                      ? event.description.substring(0, 120)
                      : event.description}
                  {event.description.length > 120 && (
                    <span
                      onClick={() => setIsDescriptionExpanded(!isDescriptionExpanded)}
                      className="text-[var(--color-text-primary)] font-semibold cursor-pointer"
                    >
                      <span>{isDescriptionExpanded ? ` ${t('common.seeLess')}` : `... ${t('common.seeMore')}`}</span>
                    </span>
                  )}
                </p>
              </div>
            )}

            {/* Organisateurs */}
            <div>
              <h2 className="text-[16px] font-semibold font-poppins text-[var(--color-text-primary)] mb-[8px]">
                <span>{event.coHosts && event.coHosts.length > 0 ? t('common.organizers') : t('common.organizer')}</span>
              </h2>
              <div className="flex flex-col gap-[16px]">
                {[event.creator, ...(event.coHosts || [])].filter(Boolean).map((org: any) => (
                  <OrganizerCard key={org.id} org={org} currentUserId={user?.id} onOpenProfile={openUserProfile} />
                ))}
              </div>

            </div>

            {/* Participants */}
            {(() => {
              const hideAttendeeProfiles = event.isPrivate && (event as any).showParticipants === false && !isCreator && !(event.coHostIds || []).includes(user?.id);
              return (
                <div>
                  <h2 className="text-[16px] font-semibold font-poppins text-[var(--color-text-primary)] mb-[8px]">OUTSTERS</h2>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-[8px]">
                      {/* Stacked avatars or hidden indicator */}
                      {hideAttendeeProfiles ? (
                        <div className="flex items-center gap-2">
                          <div className="w-[32px] h-[32px] rounded-full bg-gray-100 dark:bg-[#252525] border border-gray-300 dark:border-gray-700 flex items-center justify-center text-gray-500">
                            <Lock className="w-4 h-4" />
                          </div>
                          <span className="text-[12px] text-gray-500 italic"><span>{t('eventDetails.profilesHidden')}</span></span>
                        </div>
                      ) : (
                        <div className="flex items-center -space-x-[8px]">
                          {displayedAttendees.map((booking: any, index: number) => {
                            const avatar = booking?.user?.profile?.avatarUrl
                            const name = booking?.user?.profile?.displayName || '?'
                            return (
                              <div key={index} className="w-[32px] h-[32px] rounded-full border-2 border-white bg-[var(--color-background-secondary)] overflow-hidden relative" style={{ zIndex: 10 - index }}>
                                <SafeImage src={avatar} alt={name} className="w-full h-full object-cover" />
                              </div>
                            )
                          })}
                        </div>
                      )}
                      {/* Count text */}
                      <p className="text-[14px] text-[var(--brand-orange-500)] font-semibold font-poppins">
                        {hasJoined ? 'Vous' : ''}
                        {extraCount > 0 ? `${hasJoined ? ' +' : '+'}${extraCount} OUTSTERS` : attendeeCount > 0 ? ` ${attendeeCount} OUTSTER${attendeeCount > 1 ? 'S' : ''}` : ''}
                      </p>
                    </div>
                    {!hideAttendeeProfiles && (
                      <button
                        onClick={() => setShowParticipantsModal(true)}
                        className="px-[12px] py-[6px] rounded-[8px] border border-[var(--border-default)] bg-[var(--color-background-primary)] text-[12px] font-medium text-[var(--color-text-secondary)] active:scale-95 transition-transform"
                      >
                        <span>{t('eventDetails.seeList')}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Commentaires */}
            <div className="border border-[var(--border-default)] rounded-[12px] bg-[var(--color-background-primary)] overflow-hidden h-[400px]">
              <EventComments eventId={event.id} organizerId={event.creatorId} />
            </div>

            {/* Section Participation */}
            <div>
              <p className="text-[16px] font-semibold font-poppins text-[var(--color-text-primary)] mb-[8px]">Participation</p>

              {hasPool ? (
                /* ── CAGNOTTE BLOCK ── */
                <div className="space-y-[16px] bg-[var(--color-background-alt)] p-[16px] rounded-[12px] border border-[var(--border-default)]">
                  <div className="flex items-center justify-between border-b border-[var(--border-default)] border-dashed pb-[12px]">
                    <span className="text-[18px] font-normal text-[#FF7A00]" style={{ fontFamily: "'Mochiy Pop One', sans-serif" }}>{t('common.pool')}</span>
                    {(hasJoined || isCreator) && (
                      <button
                        onClick={() => setShowContributionsModal(true)}
                        className="px-[12px] py-[6px] rounded-[8px] border border-[var(--border-default)] bg-white dark:bg-[#1A1A1A] text-[12px] font-medium text-[var(--color-text-primary)] active:scale-95 transition-transform"
                      >
                        <span>{t('eventDetails.seeContributions')}</span>
                      </button>
                    )}
                  </div>

                  {/* Grid Stats */}
                  <div className="flex flex-col gap-[12px]">
                    <div className="flex items-center justify-between pb-[12px] border-b border-[#CED1D3] dark:border-[#444] border-dashed">
                      <span className="text-[14px] font-normal font-poppins text-[#404040] dark:text-gray-300">Objectif</span>
                      <span className="text-[14px] font-semibold font-inter text-[#007BFF] dark:text-[#3B82F6]">{cagnoteBudget.toLocaleString()} F CFA</span>
                    </div>
                    <div className="flex items-center justify-between pb-[12px]">
                      <span className="text-[14px] font-normal font-poppins text-[#404040] dark:text-gray-300">{t('common.collected')}</span>
                      <span className="text-[14px] font-bold font-inter text-[#00A35F] dark:text-[#10B981]">{cagnoteCollected.toLocaleString()} F</span>
                    </div>
                    <div className="flex items-center justify-between pb-[12px]">
                      <span className="text-[14px] font-normal font-poppins text-[#404040] dark:text-gray-300">Restant</span>
                      <span className="text-[14px] font-bold font-inter text-[#FF7A00]">{cagnoteRemaining.toLocaleString()} F</span>
                    </div>
                    <div className="flex items-center justify-between pb-[12px]">
                      <span className="text-[14px] font-normal font-poppins text-[#404040] dark:text-gray-300">Progression</span>
                      <div className="flex items-center justify-center px-[3px] py-[1px] bg-[#FF7A00] rounded-[4px] min-w-[36px] h-[22px]">
                        <span className="text-[14px] font-medium font-inter text-white">{cagnoteProgress}%</span>
                      </div>
                    </div>
                    <div className="flex items-center justify-between pt-[4px]">
                      <span className="text-[14px] font-normal font-poppins text-[#404040] dark:text-gray-300">Participation</span>
                      <span className="text-[14px] font-normal font-inter text-[#1B1818] dark:text-white">
                        A partir de <span className="text-[#007BFF] dark:text-[#3B82F6] font-semibold">{(minPoolAmount || 0).toLocaleString()}F</span>
                      </span>
                    </div>
                  </div>

                  {event.registrationDeadline && (
                    <div className="mt-[16px] flex flex-row items-start p-[12px_16px] gap-[12px] bg-[#FFF9EC] dark:bg-orange-500/10 rounded-[8px] w-full box-border">
                      <div className="flex-none w-[20px] h-[20px] relative flex items-center justify-center">
                        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
                          <path d="M4.93367 4.9344C6.79823 3.06984 7.73051 2.13756 8.82101 1.83001C9.59168 1.61265 10.4075 1.61265 11.1782 1.83001C12.2687 2.13756 13.2009 3.06984 15.0655 4.9344C16.9301 6.79896 17.8623 7.73124 18.1699 8.82174C18.3873 9.59241 18.3873 10.4082 18.1699 11.1789C17.8623 12.2694 16.9301 13.2017 15.0655 15.0662C13.2009 16.9308 12.2687 17.8631 11.1782 18.1707C10.4075 18.388 9.59168 18.388 8.82101 18.1707C7.73051 17.8631 6.79823 16.9308 4.93367 15.0662C3.06911 13.2017 2.13683 12.2694 1.82928 11.1789C1.61192 10.4082 1.61192 9.59241 1.82928 8.82174C2.13683 7.73124 3.06911 6.79896 4.93367 4.9344Z" stroke="#FF7A00" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"/>
                          <path d="M10 6.66699V10.0003" stroke="#FF7A00" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"/>
                          <path d="M10.1038 13.1253H9.99959M10.2079 13.1253C10.2079 13.2404 10.1147 13.3337 9.99959 13.3337C9.88451 13.3337 9.79126 13.2404 9.79126 13.1253C9.79126 13.0102 9.88451 12.917 9.99959 12.917C10.1147 12.917 10.2079 13.0102 10.2079 13.1253Z" stroke="#FF7A00" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"/>
                        </svg>
                      </div>
                      <div className="flex-1 font-inter font-medium text-[12px] leading-[16px] text-[#404040] dark:text-gray-300">
                        <span>{t('eventDetails.regDeadline')}: </span><span className="text-[#FF7A00]">
                          {(() => {
                            try {
                              return format(parseSafeDate(event.registrationDeadline), "dd MMMM yyyy", { locale: dateLocale() });
                            } catch(e) { return t('common.dateUnknown') }
                          })()}
                        </span>
                      </div>
                    </div>
                  )}

                  {isOrganizer && new Date() > parseSafeDate(event?.registrationDeadline || event?.startAt) && (
                    <button
                      onClick={() => setShowPoolManagementModal(true)}
                      className="w-full flex items-center justify-center gap-2 py-[12px] rounded-[8px] border border-[#CED1D3] dark:border-[#444] bg-orange-50 dark:bg-orange-500/10 text-[14px] font-medium text-[#FF7A00] active:scale-95 transition-transform"
                    >
                      <Briefcase className="w-4 h-4" />
                      <span>{t('eventDetails.managePool')}</span>
                    </button>
                  )}

                  {/* Bouton de contribution à la cagnotte (accessible à TOUS avec option anonyme) */}
                  <button
                    onClick={() => {
                      if (isPastDeadline) return toast.info(t('eventDetails.toasts.regClosed'));
                      if (!user) {
                        toast.error(t('eventDetails.toasts.loginToContribute'));
                        navigate('/login');
                        return;
                      }
                      navigate(`/events/${id}/pay?type=contribution`);
                    }}
                    disabled={isPastDeadline}
                    className={`w-full flex items-center justify-between py-[12px] px-4 rounded-[10px] border border-[#FF7A00] bg-[#FFF9EC] dark:bg-[#FF7A00]/10 text-[14px] font-semibold text-[#FF7A00] mt-[16px] ${isPastDeadline ? 'opacity-50 cursor-not-allowed' : 'active:scale-95 transition-transform shadow-sm'}`}
                  >
                    <div className="flex items-center gap-2">
                      <EyeOff className="w-4 h-4 text-[#FF7A00] shrink-0" />
                      <span>{hasJoined ? t('eventDetails.contributeAgain') : t('eventDetails.joinPool')}</span>
                    </div>
                    <span className="text-[11px] font-medium bg-[#FF7A00]/15 px-2 py-0.5 rounded-full text-[#FF7A00]">
                      Don anonyme possible
                    </span>
                  </button>

                  {hasJoined && participationPaid && event.poolTarget > 0 && !isCreator && (event.status === 'COMPLETED' || new Date() > new Date(event.endAt)) && (payoutStatus?.breakdowns?.find((b: any) => b.userId === user?.id)?.remainingAmount > 0) && (
                    <button
                      onClick={() => setShowRefundModal(true)}
                      className={`w-full flex items-center justify-center gap-2 py-[12px] rounded-[8px] border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-900/10 text-[14px] font-medium text-red-600 dark:text-red-400 mt-[8px] active:scale-95 transition-transform`}
                    >
                      <span>{t('eventDetails.requestRefund')}</span>
                    </button>
                  )}
                </div>
              ) : event.ticketingEnabled ? (
                /* ── BILLETTERIE MULTI-TARIFS ── */
                <EventTicketingBlock
                  eventId={event.id}
                  hasTickets={hasRealTickets(event, myBookingData)}
                  isEnded={isEventFinished}
                  onBuy={() => {
                    if (!user) { toast.error(t('eventDetails.toasts.loginToJoin')); navigate('/login'); return }
                    setShowTicketPurchase(true)
                  }}
                  onShowTickets={() => setShowMyTickets(true)}
                />
              ) : (
                /* ── STANDARD PARTICIPATION BLOCK ── */
                <div className="rounded-[14px] bg-gray-50 dark:bg-[#222222] p-4 flex items-center justify-between">
                  <span className="text-[14px] text-gray-900 dark:text-white font-medium">{t('common.amount')}</span>
                  <span className="text-[14px] font-bold text-[#007AFF]">
                    {amountToPay > 0 ? `${amountToPay.toLocaleString()} F CFA` : getEventParticipationMode(event)}
                  </span>
                </div>
              )}
            </div>

            {/* Payout Approval Banner for Participants */}
            {event && !!user && user.id !== event.creatorId && event.poolClosedAt && myBooking?.poolValidationStatus === 'PENDING' && !isNegligentValidator && canValidateOrDelegate && (
              <div className="mt-4 p-4 rounded-xl border border-[#10B981] bg-[#F0FDF4] dark:bg-[#10B981]/10 dark:border-[#10B981]/30">
                <h3 className="text-[15px] font-bold text-[#047857] dark:text-[#34D399] mb-1">Validation requise</h3>
                <p className="text-[13px] text-[#065F46] dark:text-[#A7F3D0] mb-3 leading-tight">
                  <span>{t('eventDetails.releaseRequestedInfo')}</span>
                </p>
                <button
                  onClick={() => navigate(`/events/${event.id}/pool-validation`)}
                  className="w-full flex items-center justify-center py-[10px] bg-[#10B981] text-white text-[14px] font-bold rounded-[8px] active:scale-95 transition-transform"
                >
                  <span>{t('eventDetails.validateMyShare')}</span>
                </button>
              </div>
            )}

          </div>
        </div>
      </div>

        {/* ── Sticky Footer ── */}
        <div
          className="absolute bottom-0 left-0 right-0 bg-[var(--color-background-primary)] px-4 pt-4 pb-safe-4 border-t border-[var(--border-default)] flex items-center gap-3 z-10"
        >
          {hasJoined ? (
            /* Participant or Creator: two buttons */
            <>
              {/* Participation confirmée = billet d'accès (QR), gratuit ou payant : « Mon billet »
                  toujours visible dans la barre du bas (le partage reste disponible dans l'en-tête) */}
              {hasAccessTicket(myBookingData) ? (
                <Button
                  variant="outline"
                  onClick={() => setShowMyTickets(true)}
                  className="flex-[0.45] flex items-center justify-center gap-2 rounded-full font-semibold border-[#FF7A00] text-[#FF7A00]"
                >
                  <Ticket className="w-4 h-4" aria-hidden="true" />
                  <span>{t('tickets.myTicketsShort')}</span>
                </Button>
              ) : (
              <Button
                variant="outline"
                onClick={handleShare}
                className="flex-[0.45] flex items-center justify-center gap-2 rounded-full font-semibold border-[var(--border-default)] text-[var(--color-text-primary)]"
              >
                <CustomShareIcon />
                <span>{t('common.share')}</span>
              </Button>
              )}
              {event?.status === 'PUBLISHED' && (
                <Button
                  onClick={goToChat}
                  disabled={goingToChat}
                  className="flex-[0.55] flex items-center justify-center gap-2 rounded-full font-semibold bg-[var(--brand-orange-500)] text-white hover:opacity-90 disabled:opacity-70"
                >
                  {goingToChat ? <Loader2 className="w-4 h-4 animate-spin" /> : <CustomChatIcon />}
                  <span>{t('eventDetails.openChat')}</span>
                </Button>
              )}
            </>
          ) : isPendingParticipant || isRejectedParticipant ? (
            <JoinPendingScreen 
              event={event}
              status={myBookingData.status as any}
              organizer={event.creator}
              isCancelling={joinMutation.isPending}
              onCancel={() => {
                eventsApi.leave(id!).then(() => {
                  qc.invalidateQueries({ queryKey: ['events', id] })
                  qc.invalidateQueries({ queryKey: ['events', id, 'my-booking'] })
                  toast.success(t('eventDetails.toasts.requestCancelled'))
                })
              }}
            />
          ) : isApprovedButUnpaid ? (
            /* APPROVED: demande acceptée mais paiement requis */
            <div className="flex flex-col gap-2 w-full">
              <div className="flex items-center gap-2 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-700 rounded-2xl px-4 py-2">
                <span className="text-lg">✅</span>
                <div className="flex-1">
                  <p className="text-[13px] font-semibold text-green-800 dark:text-green-300"><span>{t('eventDetails.approvedTitle')}</span></p>
                  <p className="text-[11px] text-green-600 dark:text-green-400"><span>{t('eventDetails.approvedDesc')}</span></p>
                </div>
              </div>
              <Button
                onClick={() => navigate(`/events/${id}/pay?amount=${event.price}&type=participation`)}
                className="flex-1 rounded-full font-medium text-[14px] font-poppins"
              >
                <span>{t('eventDetails.payParticipation', { price: event.price })}</span>
              </Button>
            </div>
          ) : hasPool ? (
            <div className="flex items-center gap-2 w-full">
              <Button
                variant="outline"
                onClick={() => {
                  if (!user) {
                    toast.error(t('eventDetails.toasts.loginToDonate'));
                    navigate('/login');
                    return;
                  }
                  navigate(`/events/${id}/pay?type=contribution`);
                }}
                className="flex-[0.4] rounded-full font-medium text-[13px] font-poppins border-[#FF7A00] text-[#FF7A00] flex items-center justify-center gap-1.5 active:scale-95 transition-transform"
              >
                <EyeOff className="w-4 h-4 text-[#FF7A00]" />
                <span>{t('eventDetails.donate')}</span>
              </Button>
              <Button
                onClick={() => {
                  if (isPastDeadline) return toast.info(t('eventDetails.toasts.regClosed'));
                  if (isEventFinished) return toast.info(t('eventDetails.toasts.eventEnded'));
                  handleJoin();
                }}
                disabled={joinMutation.isPending || isFull || isPastDeadline || isEventFinished || bookingLoading}
                className="flex-[0.6] rounded-full font-medium text-[14px] font-poppins"
              >
                {joinMutation.isPending || bookingLoading ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : isEventFinished ? (
                  t('eventDetails.ended')
                ) : isFull ? (
                  t('eventDetails.full')
                ) : isPastDeadline ? (
                  t('eventDetails.closed')
                ) : event?.requiresApproval ? (
                  t('eventDetails.requestToJoin')
                ) : (
                  t('eventDetails.join')
                )}
              </Button>
            </div>
          ) : event.isPrivate ? (
            <div className="flex-1 flex flex-col items-center gap-1.5">
              <Button
                disabled
                className="w-full rounded-full font-medium text-[14px] font-poppins bg-gray-200 dark:bg-gray-800 text-gray-500 dark:text-gray-400 cursor-not-allowed flex items-center justify-center gap-2"
              >
                <Lock className="w-4 h-4" />
                <span>{t('eventDetails.inviteOnly')}</span>
              </Button>
              <button
                type="button"
                onClick={() => navigate('/scan-qr')}
                className="text-[12px] text-[var(--brand-orange-500)] font-medium hover:underline py-0.5"
              >
                <span>{t('eventDetails.haveCode')}</span>
              </button>
            </div>
          ) : (
            <Button
              onClick={() => {
                if (isPastDeadline) return toast.info(t('eventDetails.toasts.regClosed'));
                if (isEventFinished) return toast.info(t('eventDetails.toasts.eventEnded'));
                handleJoin();
              }}
              disabled={joinMutation.isPending || isFull || isPastDeadline || isEventFinished || bookingLoading}
              className="flex-1 rounded-full font-medium text-[14px] font-poppins"
            >
              {joinMutation.isPending || bookingLoading ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : isEventFinished ? (
                t('eventDetails.ended')
              ) : isFull ? (
                t('eventDetails.full')
              ) : isPastDeadline ? (
                t('eventDetails.closed')
              ) : event?.ticketingEnabled ? (
                t('ticketing.purchase.buyTickets')
              ) : event?.requiresApproval ? (
                t('eventDetails.requestToJoin')
              ) : (
                t('eventDetails.joinEvent')
              )}
            </Button>
          )}
        </div>
      </div>

      {/* ── Billetterie : achat ── */}
      {event?.ticketingEnabled && (
        <TicketPurchaseSheet event={event} open={showTicketPurchase} onClose={() => setShowTicketPurchase(false)} />
      )}
      {/* ── Billet d'accès : pour TOUTE participation confirmée (gratuite ou payante) ── */}
      {event && (
        <MyTicketModal
          eventId={event.id}
          eventTitle={event.title}
          eventDate={event.startAt}
          open={showMyTickets}
          onClose={() => setShowMyTickets(false)}
        />
      )}

      {/* ── Join Event Bottom Sheet ── */}
      {event && (
        <JoinEventBottomSheet
          event={event}
          isOpen={showJoinModal}
          onClose={() => setShowJoinModal(false)}
          isApprovedButUnpaid={isApprovedButUnpaid}
        />
      )}

      {showContributeModal && event && (
        <ContributeModal
          event={event}
          onClose={() => setShowContributeModal(false)}
          onConfirm={handleConfirmContribute}
        />
      )}

      {showPoolManagementModal && event && (
        <PoolManagementModal
          event={event}
          isCreator={isCreator}
          isCoHost={!!user && !!event?.coHostIds?.includes(user.id)}
          currentUserId={user?.id}
          onClose={() => setShowPoolManagementModal(false)}
          onReleaseFunds={isCreator && canWithdrawMoney() ? () => { setShowPoolManagementModal(false); setShowReleaseModal(true) } : undefined}
          onApproveFunds={() => approvePayoutMutation.mutate()}
          isApproving={approvePayoutMutation.isPending}
        />
      )}

      {/* QR Code Modal */}
      {showQRModal && event && (
        <div className="absolute inset-0 z-50 bg-black/60 flex items-center justify-center px-5 animate-in fade-in duration-200">
          <div className="w-full max-w-sm bg-white dark:bg-[#1A1A1A] rounded-3xl p-6 shadow-2xl relative">
            <button onClick={() => setShowQRModal(false)} className="absolute top-4 right-4 w-8 h-8 bg-gray-100 dark:bg-[#2a2a2a] rounded-full flex items-center justify-center">
              <X className="w-4 h-4 text-gray-500 dark:text-gray-400" />
            </button>
            <div className="text-center mb-6">
              <div className="w-12 h-12 bg-orange-50 text-action-primary rounded-full flex items-center justify-center mx-auto mb-3">
                <Lock className="w-6 h-6" />
              </div>
              <h3 className="text-[18px] font-bold text-gray-900 dark:text-white mb-1"><span>{t('eventDetails.privateEvent')}</span></h3>
              <p className="text-[14px] text-gray-500 dark:text-gray-400 leading-tight"><span>{t('eventDetails.scanQr')}</span></p>
            </div>
            <div className="bg-gray-50 dark:bg-[#222222] p-6 rounded-2xl flex flex-col items-center justify-center border border-gray-100 dark:border-white/10 mb-6">
              <div className="bg-white dark:bg-[#1A1A1A] p-3 rounded-xl shadow-sm mb-4">
                {event.joinCode ? (
                  <QRCodeSVG value={event.joinCode} size={160} level="M" />
                ) : (
                  <div className="w-[160px] h-[160px] flex items-center justify-center text-gray-400 text-sm">Code indisponible</div>
                )}
              </div>
              <div className="flex items-center gap-3">
                <span className="text-[28px] font-mono font-bold text-gray-800 dark:text-gray-200 tracking-widest bg-gray-200/50 px-4 py-2 rounded-xl">
                  {event.joinCode || '-'}
                </span>
                <button
                  onClick={() => {
                    const code = event.joinCode!;
                    navigator.clipboard?.writeText(code).then(() => {
                      setCodeCopied(true);
                      setTimeout(() => setCodeCopied(false), 2000);
                    });
                  }}
                  className="w-10 h-10 bg-action-primary text-white rounded-xl flex items-center justify-center active:scale-95"
                >
                  {codeCopied ? <Check className="w-5 h-5" /> : <Copy className="w-5 h-5" />}
                </button>
              </div>
            </div>
            <button onClick={() => setShowQRModal(false)} className="w-full py-3 bg-gray-900 text-white rounded-xl font-bold text-[15px]">
              <span>{t('common.close')}</span>
            </button>
          </div>
        </div>
      )}

      {/* Refund Modal */}
      {showRefundModal && (
        <div className="absolute inset-0 z-50 bg-black/40 flex items-end justify-center">
          <div className="w-full bg-white dark:bg-[#1A1A1A] rounded-t-[20px] shadow-2xl p-5 pb-[calc(1rem+env(safe-area-inset-bottom))] animate-in slide-in-from-bottom duration-300">
            <h3 className="text-[18px] font-bold text-gray-900 dark:text-white mb-2"><span>{t('eventDetails.requestRefund')}</span></h3>
            <p className="text-[14px] text-gray-500 mb-4"><span>{t('eventDetails.refundIntro')}</span></p>
            <textarea
              className="w-full h-24 p-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#222] text-[16px] mb-4 focus:outline-none focus:border-red-500"
              placeholder={t('eventDetails.refundPlaceholder')}
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
            />
            <div className="flex gap-3">
              <Button
                variant="outline"
                className="flex-1 rounded-full h-12"
                onClick={() => { setShowRefundModal(false); setRefundReason(''); }}
              >
                <span>{t('common.cancel')}</span>
              </Button>
              <Button
                className="flex-1 rounded-full h-12 bg-red-500 hover:bg-red-600 text-white"
                disabled={!refundReason.trim() || refundMutation.isPending}
                onClick={() => refundMutation.mutate(refundReason)}
              >
                <span>{refundMutation.isPending ? t('common.sending') : t('common.confirm')}</span>
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Release Pool Modal */}
      {showReleaseModal && event && (
        <div className="absolute inset-0 z-50 bg-black/40 flex items-end justify-center">
          <div className="w-full bg-white dark:bg-[#1A1A1A] rounded-t-[20px] shadow-2xl animate-in slide-in-from-bottom duration-300">
            <div className="flex justify-center pt-3 pb-1">
              <div className="w-10 h-1 bg-gray-200 rounded-full" />
            </div>
            <div className="flex items-center justify-between px-5 py-3">
              <span className="text-[15px] font-semibold text-gray-900 dark:text-white"><span>{t('eventDetails.releaseFunds')}</span></span>
              <button onClick={() => setShowReleaseModal(false)} className="w-7 h-7 rounded-full bg-gray-100 dark:bg-[#2a2a2a] flex items-center justify-center">
                <X className="w-4 h-4 text-gray-500 dark:text-gray-400" />
              </button>
            </div>
            <div className="px-5 pb-8">
              <p className="text-[13px] text-gray-500 dark:text-gray-400 mb-5 leading-relaxed">
                <span>{t('eventDetails.releaseConfirm1')}</span> <strong className="text-gray-900 dark:text-white">{cagnoteCollected.toLocaleString()} F CFA</strong> <span>{t('eventDetails.releaseConfirm2')}</span>
              </p>
              <button
                onClick={() => releasePoolMutation.mutate()}
                disabled={releasePoolMutation.isPending}
                className="w-full bg-[#10B981] text-white py-4 rounded-full font-bold text-[16px] active:scale-[0.98] transition-transform disabled:opacity-50 flex justify-center items-center gap-2"
              >
                {releasePoolMutation.isPending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Briefcase className="w-5 h-5" />}
                <span>{t('eventDetails.confirmTransfer')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Attendees Modal ── */}
      {showParticipantsModal && (
        <div className="absolute inset-0 z-50 bg-black/60 flex items-end justify-center animate-in fade-in duration-200" onClick={() => setShowParticipantsModal(false)}>
          <div className="w-full h-[80%] bg-white dark:bg-[#1A1A1A] rounded-t-3xl flex flex-col animate-in slide-in-from-bottom duration-300" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-center pt-3 pb-2 flex-shrink-0">
              <div className="w-10 h-1 bg-gray-200 rounded-full" />
            </div>
            <div className="px-5 pt-2 pb-4 flex-shrink-0 text-center">
              <h3 className="text-[17px] font-bold text-gray-900 dark:text-white">OUTSTERS</h3>
            </div>

            <div className="flex-1 overflow-y-auto" style={{ scrollbarWidth: 'none' }}>
              {attendeesLoading ? (
                <div className="flex justify-center py-10"><Loader2 className="w-8 h-8 animate-spin text-action-primary" /></div>
              ) : (Array.isArray(attendeesData) ? attendeesData : attendeesData?.data || [])?.length > 0 ? (
                <div>
                  {(Array.isArray(attendeesData) ? attendeesData : attendeesData?.data || []).map((booking: any) => {
                    const avatar = booking?.user?.profile?.avatarUrl
                    const name = booking?.user?.profile?.displayName || '?'
                    const isVerified = booking?.user?.profile?.isVerified
                    const isDeleted = name === 'Utilisateur Supprimé' || booking?.user?.profile?.isActive === false || booking?.user?.isActive === false;
                    
                    return (
                      <div key={booking.id} className={`flex flex-col border-b border-gray-100 dark:border-gray-800 last:border-0 ${isDeleted ? 'opacity-50 grayscale' : ''}`}>
                        <button
                          className="w-full flex items-center gap-3 px-5 py-3 transition-colors text-left"
                          onClick={() => {
                            if (!isDeleted) {
                              openUserProfile(
                                booking.user.id, 
                                { displayName: name, avatarUrl: avatar },
                                { title: event?.title || t('common.event'), coverUrl: event?.coverUrl }
                              )
                            }
                          }}
                          disabled={isDeleted}
                        >
                          <div className="w-10 h-10 rounded-full overflow-hidden bg-gray-200 shrink-0">
                            <SafeImage
                              src={avatar}
                              alt={name}
                              className="w-full h-full object-cover"
                              fallback={
                                <div className="w-full h-full bg-[#FF7A00] flex items-center justify-center text-white font-bold text-[14px]">
                                  {name.charAt(0).toUpperCase()}
                                </div>
                              }
                            />
                          </div>
                          <div className="flex flex-col flex-1 items-start">
                            <div className="flex items-center gap-1">
                              <p className={`text-[14px] font-semibold ${isDeleted ? 'text-gray-500 line-through' : 'text-gray-900 dark:text-white'}`}>{name}</p>
                              {isVerified && <VerifiedBadge size={16} />}
                            </div>
                            {delegationsMap[booking.user.id] && delegationsMap[booking.user.id].length > 0 && (
                              <div className="flex items-center gap-1 mt-1 bg-blue-50 dark:bg-blue-900/30 px-2 py-0.5 rounded-full">
                                <Shield className="w-3 h-3 text-blue-600 dark:text-blue-400" />
                                <span className="text-[11px] font-medium text-blue-700 dark:text-blue-300">
                                  Validateur ({delegationsMap[booking.user.id].length} personne{delegationsMap[booking.user.id].length > 1 ? 's' : ''})
                                </span>
                              </div>
                            )}
                          </div>
                        </button>
                        {delegationsMap[booking.user.id] && delegationsMap[booking.user.id].length > 0 && (
                          <div className="px-5 pb-3 pt-1">
                            <p className="text-[12px] text-gray-500 dark:text-gray-400 mb-2"><span>{t('eventDetails.delegationsFrom')}</span></p>
                            <div className="flex flex-wrap gap-2">
                              {delegationsMap[booking.user.id].map((delBooking: any) => (
                                <div key={delBooking.id} className="flex items-center gap-1.5 bg-gray-100 dark:bg-[#333] px-2 py-1 rounded-full">
                                  <div className="w-4 h-4 rounded-full overflow-hidden bg-gray-200">
                                    <img src={delBooking.user?.profile?.avatarUrl || ''} className="w-full h-full object-cover" />
                                  </div>
                                  <span className="text-[11px] font-medium text-gray-700 dark:text-gray-300">
                                    {delBooking.user?.profile?.displayName || t('common.anonymous')}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-16 px-4">
                  <div className="w-16 h-16 bg-gray-50 dark:bg-[#2A2A2A] rounded-full flex items-center justify-center mb-4">
                    <Users className="w-8 h-8 text-gray-400" />
                  </div>
                  <p className="text-gray-500 dark:text-gray-400 text-[15px] font-medium text-center">
                    <span>{t('eventDetails.noOutsters')}</span>
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Contributions Modal ── */}
      {showContributionsModal && (
        <div className="absolute inset-0 z-50 bg-black/60 flex items-end justify-center animate-in fade-in duration-200" onClick={() => setShowContributionsModal(false)}>
          <div className="w-full h-[80%] bg-white dark:bg-[#1A1A1A] rounded-t-3xl flex flex-col animate-in slide-in-from-bottom duration-300" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-center pt-3 pb-2 flex-shrink-0">
              <div className="w-10 h-1 bg-gray-200 rounded-full" />
            </div>
            <div className="px-5 pt-2 pb-4 flex-shrink-0 text-center">
              <h3 className="text-[17px] font-bold text-gray-900 dark:text-white">Contributions</h3>
            </div>

            <div className="flex-1 overflow-y-auto" style={{ scrollbarWidth: 'none' }}>
              {attendeesLoading ? (
                <div className="flex justify-center py-10"><Loader2 className="w-8 h-8 animate-spin text-action-primary" /></div>
              ) : (Array.isArray(attendeesData) ? attendeesData : attendeesData?.data || [])?.length > 0 ? (
                <div>
                  {(() => {
                    const groupedContributions = (Array.isArray(attendeesData) ? attendeesData : attendeesData?.data || []).reduce((acc: any, booking: any) => {
                      const isAnon = booking.isAnonymous;
                      const key = isAnon ? `anon-${booking.id}` : booking?.user?.id;
                      if (!key) return acc;
                      const amt = Number(booking?.totalPaid || booking?.amount || booking?.paidAmount || 0);
                      if (amt <= 0) return acc;
                      if (!acc[key]) {
                        acc[key] = { ...booking, totalAmount: 0 };
                      }
                      acc[key].totalAmount += amt;
                      return acc;
                    }, {});
                    const contributionsList = Object.values(groupedContributions).sort((a: any, b: any) => b.totalAmount - a.totalAmount);

                    return contributionsList.map((booking: any) => {
                      const isAnon = booking.isAnonymous
                      const avatar = booking?.user?.profile?.avatarUrl
                      const name = isAnon ? 'Contribution anonyme' : (booking?.user?.profile?.displayName || '?')
                      const isVerified = isAnon ? false : booking?.user?.profile?.isVerified
                      const amount = booking?.totalAmount
                      return (
                        <button
                          key={booking.id}
                          className="w-full flex items-center gap-3 px-5 py-3 active:bg-gray-50 dark:bg-[#222222] transition-colors text-left"
                          disabled={isAnon}
                          onClick={() => {
                            if (!isAnon && booking?.user?.id) {
                              openUserProfile(
                                booking.user.id, 
                                { displayName: name, avatarUrl: avatar },
                                { title: event?.title || t('common.event'), coverUrl: event?.coverUrl }
                              )
                            }
                          }}
                        >
                          <div className="w-10 h-10 rounded-full overflow-hidden bg-gray-200 dark:bg-gray-800 shrink-0 flex items-center justify-center">
                            {isAnon ? (
                              <div className="w-full h-full bg-[#FF7A00]/10 flex items-center justify-center">
                                <EyeOff className="w-5 h-5 text-[#FF7A00]" />
                              </div>
                            ) : (
                              <SafeImage
                                src={avatar}
                                alt={name}
                                className="w-full h-full object-cover"
                                fallback={
                                  <div className="w-full h-full bg-[#FF7A00] flex items-center justify-center text-white font-bold text-[14px]">
                                    {name.charAt(0).toUpperCase()}
                                  </div>
                                }
                              />
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 flex-1">
                            <p className="text-[14px] font-semibold text-gray-900 dark:text-white">{name}</p>
                            {isVerified && <VerifiedBadge size={16} />}
                            {isAnon && (
                              <span className="text-[10px] bg-[#FF7A00]/10 text-[#FF7A00] font-medium px-2 py-0.5 rounded-full">
                                {t('common.anonymous')}
                              </span>
                            )}
                          </div>
                          {amount > 0 && (
                            <span className="text-[13px] font-semibold text-[#FF7A00]">{Number(amount).toLocaleString()} F</span>
                          )}
                        </button>
                      )
                    });
                  })()}
                </div>
              ) : (
                <div className="text-center py-10 text-gray-400 text-[14px]"><span>{t('eventDetails.noContributions')}</span></div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Signalement de l'événement */}
      <ReportModal
        open={showReportEvent}
        type="GROUP_OR_CHAT"
        onClose={() => setShowReportEvent(false)}
        isPending={reportEventMut.isPending}
        onConfirm={(reason) => reportEventMut.mutate(reason)}
      />
      {/* Invite / Share Modal */}
      {showInviteModal && event && (
        <ShareModal
          eventId={event.id}
          eventTitle={event.title}
          onClose={() => setShowInviteModal(false)}
        />
      )}

      {/* Pending Bookings Modal (Organizer) */}
      {showPendingModal && isOrganizer && (
        <div className="absolute inset-0 z-50 bg-black/60 flex items-end justify-center animate-in fade-in duration-200" onClick={() => setShowPendingModal(false)}>
          <div className="w-full h-[70%] bg-white dark:bg-[#1A1A1A] rounded-t-3xl flex flex-col animate-in slide-in-from-bottom duration-300" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-center pt-3 pb-2 flex-shrink-0">
              <div className="w-10 h-1 bg-gray-200 rounded-full" />
            </div>
            <div className="px-5 py-3 flex items-center justify-between border-b border-gray-100 dark:border-white/10 flex-shrink-0">
              <h3 className="text-[17px] font-bold text-gray-900 dark:text-white"><span>{t('eventDetails.pendingRequests')}</span></h3>
              <button onClick={() => setShowPendingModal(false)} className="w-8 h-8 bg-gray-100 dark:bg-[#2a2a2a] rounded-full flex items-center justify-center">
                <X className="w-4 h-4 text-gray-500 dark:text-gray-400" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4 pb-10" style={{ scrollbarWidth: 'none' }}>
              {!pendingBookingsData?.data || pendingBookingsData.data.length === 0 ? (
                <div className="text-center py-10">
                  <p className="text-gray-400 text-[14px]"><span>{t('eventDetails.noPending')}</span></p>
                </div>
              ) : (
                <div className="space-y-3">
                  {pendingBookingsData.data.map((booking: any) => (
                    <div key={booking.id} className="bg-orange-50 rounded-2xl p-4 flex items-center gap-3">
                      <SafeImage
                        src={booking.user.profile?.avatarUrl}
                        alt={booking.user.profile?.displayName}
                        className="w-12 h-12 rounded-full object-cover flex-shrink-0"
                        fallback={<div className="w-12 h-12 rounded-full flex items-center justify-center text-lg font-bold text-white bg-[#FF7A00]">{(booking.user.profile?.displayName || 'A').charAt(0)}</div>}
                      />
                      <div className="flex-1 min-w-0">
                        <p className="font-bold text-gray-900 dark:text-white text-[14px]">{booking.user.profile?.displayName}</p>
                        <p className="text-gray-500 dark:text-gray-400 text-[12px]">@{booking.user.profile?.username}</p>
                      </div>
                      <div className="flex gap-2 flex-shrink-0">
                        <button
                          onClick={async () => {
                            try {
                              await eventsApi.approveBooking(id!, booking.id)
                              toast.success(t('eventDetails.toasts.requestAccepted'))
                              refetchPending()
                              qc.invalidateQueries({ queryKey: ['events', id] })
                            } catch { toast.error('Erreur') }
                          }}
                          className="w-9 h-9 rounded-full bg-green-500 text-white flex items-center justify-center font-bold active:scale-95"
                        >✓</button>
                        <button
                          onClick={async () => {
                            try {
                              await eventsApi.rejectBooking(id!, booking.id)
                              toast.success(t('eventDetails.toasts.requestDeclined'))
                              refetchPending()
                              qc.invalidateQueries({ queryKey: ['events', id] })
                            } catch { toast.error('Erreur') }
                          }}
                          className="w-9 h-9 rounded-full bg-red-500 text-white flex items-center justify-center font-bold active:scale-95"
                        >✕</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

    </>
  )
}

function OrganizerCard({ org, currentUserId, onOpenProfile }: { org: any, currentUserId: string | undefined, onOpenProfile: any }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [optimisticFollowing, setOptimisticFollowing] = useState<boolean | null>(null);
  const [dmPending, setDmPending] = useState(false);

  const { data: orgProfile } = useQuery({
    queryKey: ['users', org.id],
    queryFn: () => usersApi.getById(org.id),
    enabled: !!org.id,
  });

  const orgName = org.profile?.displayName || orgProfile?.displayName || t('common.organizer');
  const orgAvatar = org.profile?.avatarUrl || orgProfile?.avatarUrl;
  const orgFollowers = orgProfile?.followersCount || org.profile?.followersCount || 0;
  const orgEvents = orgProfile?.detailedStats?.eventsCount || orgProfile?.eventsCount || org.detailedStats?.eventsCount || org.profile?.eventsCount || 0;
  const rawRating = Number(orgProfile?.detailedStats?.rating || orgProfile?.rating || org.detailedStats?.rating || org.profile?.rating || 0);
  const orgRating = rawRating > 0 ? rawRating.toFixed(1) : null;
  const serverFollowing = orgProfile?.isFollowing || false;
  const isFollowing = optimisticFollowing !== null ? optimisticFollowing : serverFollowing;

  // Detect deleted accounts: backend sets displayName to 'Utilisateur Supprimé' and isActive:false
  const isDeletedAccount =
    orgName === 'Utilisateur Supprimé' ||
    orgProfile?.isActive === false ||
    (org as any).isActive === false;

  const handleMessage = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (dmPending) return;
    setDmPending(true);
    try {
      const conv = await chatApi.createDM(org.id);
      navigate(`/chat/${conv.id}`);
    } catch {
      toast.error(t('eventDetails.toasts.chatStartError'));
      setDmPending(false);
    }
  };

  const handleFollow = (e: React.MouseEvent) => {
    e.stopPropagation();
    // Optimistic: toggle immediately
    const next = !isFollowing;
    setOptimisticFollowing(next);
    const action = next ? usersApi.followUser(org.id) : usersApi.unfollowUser(org.id);
    action
      .then(() => {
        qc.invalidateQueries({ queryKey: ['users', org.id] });
      })
      .catch(() => {
        // Revert on error
        setOptimisticFollowing(!next);
        toast.error("Erreur lors de l'action");
      });
  };

  return (
    <div className="flex flex-col gap-[12px] bg-[var(--color-background-primary)] rounded-[12px] border border-[var(--border-default)] p-[12px] shadow-sm">
      {/* Row 1: avatar + infos */}
      <div 
        className="flex items-center gap-[12px] cursor-pointer"
        onClick={() => onOpenProfile(org.id, { displayName: orgName, avatarUrl: orgAvatar })}
      >
        <div className="flex-shrink-0">
          <div className="w-[40px] h-[40px] rounded-full overflow-hidden bg-gray-200">
            <SafeImage
              src={orgAvatar}
              alt={orgName}
              className="w-full h-full object-cover"
              fallback={
                <div className="w-full h-full bg-[var(--color-background-secondary)] flex items-center justify-center text-[15px] font-bold text-[var(--color-text-secondary)]">
                  {orgName.charAt(0).toUpperCase()}
                </div>
              }
            />
          </div>
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-[4px] mb-[2px]">
            <p className="text-[14px] font-semibold font-poppins text-[var(--color-text-primary)]">{orgName}</p>
            <BadgeCheck className="w-[14px] h-[14px] text-[#007AFF]" />
          </div>
          <p className="text-[12px] font-normal font-inter text-[var(--color-text-secondary)]">
            <span>{t('eventDetails.orgStats', { followers: orgFollowers, events: orgEvents })}</span> {orgRating && <span>• {orgRating} <span className="text-[#FF2E93]">★</span></span>}
          </p>
        </div>
      </div>

      {/* Row 2: action buttons (only if not the current user AND account not deleted) */}
      {currentUserId !== org.id && !isDeletedAccount && (
        <div className="flex items-center gap-[8px]">
          <button
            onClick={handleMessage}
            disabled={dmPending}
            className="flex-1 py-[6px] rounded-[100px] border border-[var(--border-default)] bg-white dark:bg-[#1A1A1A] text-[13px] font-semibold text-[var(--color-text-primary)] active:scale-95 transition-transform disabled:opacity-60"
          >
            {dmPending ? '...' : t('common.message')}
          </button>
          <button
            onClick={handleFollow}
            className={`flex-1 py-[6px] rounded-[100px] border text-[13px] font-semibold active:scale-95 transition-all ${
              isFollowing
                ? 'bg-[#FFF2E5] border-[#FF7A00] text-[#FF7A00]'
                : 'border-[var(--border-default)] bg-white dark:bg-[#1A1A1A] text-[var(--color-text-primary)]'
            }`}
          >
            <span>{isFollowing ? `✓ ${t('common.following')}` : t('common.follow')}</span>
          </button>
        </div>
      )}
    </div>
  );
}
