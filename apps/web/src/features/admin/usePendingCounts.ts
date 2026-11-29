import { useQuery } from '@tanstack/react-query'
import { apiClient } from '@/lib/api-client'

/** Dossiers en attente d'une action admin (même calcul que le résumé quotidien côté API). */
export interface PendingCounts {
  kyc: number
  charities: number
  pageVerifications: number
  reports: number
  payouts: number
}

export const pendingCountsKey = ['admin', 'pending-counts'] as const

/** Compteurs des badges rouges du menu admin — rafraîchis chaque minute et au retour sur l'onglet. */
export function usePendingCounts() {
  return useQuery({
    queryKey: pendingCountsKey,
    queryFn: () => apiClient.get<PendingCounts>('/admin/pending-counts').then((r) => r.data),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    staleTime: 30_000,
  })
}
