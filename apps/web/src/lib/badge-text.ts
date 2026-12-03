import i18n from '@/lib/i18n'

/**
 * Badge Early Adopter : réservé aux N premiers inscrits (EARLY_ADOPTER_LIMIT côté API, 100 par
 * défaut). Sa description en base peut dater d'un ancien texte : elle est toujours réécrite ici,
 * traduite, avec la bonne limite.
 */
export const EARLY_ADOPTER_LIMIT = 100

type BadgeLike = { name?: string | null; description?: string | null; conditionsLogic?: unknown }

export function isEarlyAdopterBadge(badge: BadgeLike | null | undefined): boolean {
  if (!badge) return false
  const logic = badge.conditionsLogic as { type?: unknown } | null | undefined
  return badge.name?.trim().toLowerCase() === 'early adopter' || logic?.type === 'early_adopter'
}

/** Description affichée d'un badge (Early Adopter : texte traduit, « 100 premiers ») */
export function badgeDescription(badge: BadgeLike | null | undefined): string {
  if (isEarlyAdopterBadge(badge)) {
    return i18n.t('badgesPage.earlyAdopterDescription', { count: EARLY_ADOPTER_LIMIT })
  }
  return badge?.description ?? ''
}
