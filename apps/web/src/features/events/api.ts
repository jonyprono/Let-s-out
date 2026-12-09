import { apiClient } from '@/lib/api-client'

export interface Event {
  id: string
  creatorId: string
  title: string
  description: string
  category: string
  status: string
  coverUrl?: string
  mediaUrls: string[]
  maxAttendees?: number
  currentAttendees: number
  price: number
  currency: string
  isPrivate: boolean
  requiresApproval: boolean
  showInFeed?: boolean
  showParticipants?: boolean
  allowGuestShare?: boolean
  coHostIds?: string[]
  address?: string
  city?: string
  country?: string
  latitude?: number
  longitude?: number
  startAt: string
  endAt: string
  tags: string[]
  genderRestriction?: 'ANY' | 'MALE' | 'FEMALE'
  viewCount: number
  createdAt: string
  poolDescription?: string
  registrationDeadline?: string
  creator: {
    id: string
    profile?: { 
      username: string; 
      displayName: string; 
      avatarUrl?: string;
      followersCount?: number;
      eventsCount?: number;
    }
  }
  coHosts?: {
    id: string
    profile?: { 
      username: string; 
      displayName: string; 
      avatarUrl?: string;
      followersCount?: number;
      eventsCount?: number;
    }
  }[]
  joinCode?: string
  poolTarget?: number
  poolMode?: 'libre' | 'minimum' | 'fixe'
  poolMinAmount?: number
  payoutRequest?: {
    status: 'PENDING' | 'APPROVED' | 'REJECTED'
    approvals: string[]
  }
  poolCollected?: number
  poolReleased?: boolean
  poolClosedAt?: string | null
  _count?: { bookings: number; comments?: number; reactions?: number }
  reactions?: { emoji: string }[]
  /** Résumé des réactions fourni par GET /events (évite 1 requête /reactions par carte) */
  reactionSummary?: { counts: Record<string, number>; myEmoji: string | null }
  validatorIds?: string[]
  validatorCandidates?: string[]
  validatorVoteStatus?: 'PENDING' | 'OPEN' | 'CLOSED' | 'NONE'
  validatorThreshold?: number
  expectedValidatorVotes?: number
  validatorVotes?: any[]
}

export interface EventsQuery {
  category?: string
  city?: string
  search?: string
  status?: string
  upcoming?: boolean
  limit?: number
  offset?: number
  maxPrice?: number
  date?: string
  time?: string
  ongoing?: string
  recentlyEnded?: boolean | string
}

export interface CreateEventPayload {
  title: string
  description: string
  category: string
  maxAttendees?: number
  price?: number
  currency?: string
  isPrivate?: boolean
  requiresApproval?: boolean
  showInFeed?: boolean
  showParticipants?: boolean
  allowGuestShare?: boolean
  address?: string
  city?: string
  country?: string
  latitude?: number
  longitude?: number
  startAt: string
  endAt: string
  tags?: string[]
  genderRestriction?: 'ANY' | 'MALE' | 'FEMALE'
  coverUrl?: string
  mediaUrls?: string[]
}

export interface MyTicket {
  bookingRef: string
  qrPayload: string
  checkedInAt: string | null
  /** Prix d'entrée en F CFA (0 = gratuit). Absent sur une API pas encore déployée. */
  price?: number
}

/** Une entrée validée (ou non) : un billet individuel, ou le billet unique de la réservation */
export interface AttendeeEntry {
  /** Catégorie du billet (billetterie) — null pour le billet unique d'une participation */
  ticketLabel: string | null
  price: number | null
  checkedInAt: string | null
  /** QR scanné ou code court saisi ; null pour les entrées validées avant l'enregistrement du moyen */
  method: 'QR' | 'CODE' | null
  validatedBy: { name: string | null; role: 'ORGANIZER' | 'CO_HOST' | null } | null
}

export interface AttendeeEntrySummary {
  entries: AttendeeEntry[]
}

export interface CheckInSuccess {
  result: 'VALID'
  checkedInAt: string
  participant: { name: string; avatarUrl: string | null }
  /** Catégorie du billet (billetterie multi-tarifs) — absent pour les anciens billets */
  tierName?: string | null
}

/** Corps des refus de validation (codes stables, à traduire côté app) */
export interface CheckInError {
  error: string
  code: 'CHECKIN_FORBIDDEN' | 'TICKET_INVALID_FORMAT' | 'TICKET_NOT_FOUND' | 'TICKET_WRONG_EVENT' | 'TICKET_NOT_CONFIRMED' | 'TICKET_ALREADY_USED' | 'EVENT_NOT_FOUND' | 'CHECKIN_TOO_EARLY' | 'CHECKIN_EVENT_ENDED'
  firstCheckedInAt?: string | null
  checkedInBy?: string | null
  participant?: { name: string; avatarUrl: string | null }
  tierName?: string | null
}

export const eventsApi = {
  list: (params?: EventsQuery) =>
    apiClient.get<{ data: Event[]; total: number }>('/events', { params }),

  getRecommended: () =>
    apiClient.get<{ data: Event[]; total: number }>('/events/recommended'),

  getById: (id: string) =>
    apiClient.get<Event>(`/events/${id}`),

  create: (payload: CreateEventPayload) =>
    apiClient.post<Event>('/events', payload),

  update: (id: string, payload: Partial<CreateEventPayload>) =>
    apiClient.patch<Event>(`/events/${id}`, payload),

  cancel: (id: string) =>
    apiClient.delete(`/events/${id}`),

  join: (id: string) =>
    apiClient.post(`/events/${id}/join`),

  /** Quitter : raison facultative ; participation payée → requestRefund (202 = demande envoyée) */
  leave: (id: string, body?: { reason?: string; requestRefund?: boolean }) =>
    apiClient.delete<{ message?: string; refundRequested?: boolean }>(`/events/${id}/join`, body ? { data: body } : undefined),

  /** Retrait d'un participant (organisateur / co-organisateurs). Payant : motif obligatoire + remboursement ouvert */
  removeAttendee: (id: string, userId: string, reason?: string) =>
    apiClient.post<{ removed: boolean; refundRequestId: string | null }>(`/events/${id}/attendees/${userId}/remove`, reason ? { reason } : {}).then((r) => r.data),

  getAttendees: (id: string, params?: { limit?: number; offset?: number }) =>
    apiClient.get(`/events/${id}/attendees`, { params }),

  getMyBooking: (id: string) =>
    apiClient.get<{ id: string; status: string; totalPaid: number; createdAt: string; ticketsCount?: number; /** Départ volontaire (≠ refus) */ leftAt?: string | null }>(`/events/${id}/my-booking`),

  /** Billet du participant connecté (réservation CONFIRMED) — QR = jeton secret, pas l'id de réservation */
  getMyTicket: (id: string) =>
    apiClient.get<MyTicket>(`/events/${id}/my-ticket`).then((r) => r.data),

  /** Validation à l'entrée (créateur / co-organisateurs). 200 = valide ; 409 = déjà validé / non confirmé */
  checkInTicket: (id: string, qr: string) =>
    apiClient.post<CheckInSuccess>(`/events/${id}/tickets/check-in`, { qr }).then((r) => r.data),

  /** Récapitulatif d'entrée d'un participant (créateur / co-organisateurs uniquement, 403 sinon) */
  getAttendeeEntry: (id: string, userId: string) =>
    apiClient.get<{ data: AttendeeEntrySummary }>(`/events/${id}/attendees/${userId}/entry`).then((r) => r.data.data),

  /** Invite friends to an event */
  inviteFriends: (id: string, userIds: string[]) =>
    apiClient.post(`/events/${id}/invite`, { userIds }),

  /** Get pending bookings for an event (organizer only) */
  getPendingBookings: (id: string) =>
    apiClient.get<{ data: any[] }>(`/events/${id}/pending-requests`),

  /** Approve a pending booking */
  approveBooking: async (eventId: string, bookingId: string) => {
    return apiClient.patch(`/events/${eventId}/bookings/${bookingId}/approve`)
  },
  rejectBooking: async (eventId: string, bookingId: string) => {
    return apiClient.patch(`/events/${eventId}/bookings/${bookingId}/reject`)
  },

  requestRefund: (id: string, reason: string) =>
    apiClient.post(`/events/${id}/pool/refund-request`, { reason }),
  
  // Reviews
  getPendingEvaluations: async () => {
    return apiClient.get<{ data: any[]; total: number }>('/events/pending-evaluations')
  },
  submitReview: async (eventId: string, payload: { rating: number, punctualityRating?: number, attitudeRating?: number, reliabilityRating?: number, comment?: string }) => {
    return apiClient.post(`/events/${eventId}/reviews`, payload)
  },
  getReviews: async (eventId: string) => {
    return apiClient.get(`/events/${eventId}/reviews`)
  },
  
  // Pool Release
  // Build App Store iOS : aucun appel de déblocage des fonds dans le bundle (règle 2.5.19)
  releasePool: import.meta.env.VITE_TARGET_PLATFORM === 'ios'
    ? async (_eventId: string): Promise<never> => { throw new Error('PAYOUT_UNAVAILABLE_ON_IOS') }
    : async (eventId: string) => apiClient.post(`/events/${eventId}/payout/request`),
  approvePayout: async (eventId: string) => {
    return apiClient.post(`/events/${eventId}/payout/approve`)
  },

  getPayoutStatus: (eventId: string) => apiClient.get(`/events/${eventId}/payout/status`),
  
  report: (eventId: string, data: { reason: string; description?: string; source?: 'EVENT' }) => apiClient.post(`/events/${eventId}/report`, data),

  // Upload cover
  uploadCover: async (file: File) => {
    const formData = new FormData()
    formData.append('cover', file)
    return apiClient.post<{ success: boolean; url: string }>('/events/upload-cover', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
  }
}
