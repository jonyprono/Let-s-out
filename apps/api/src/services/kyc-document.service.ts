import type { KycDocumentType, PrismaClient } from '@prisma/client'
import { eventDayKey } from '../config/event-time'

/**
 * Contrôles des pièces d'identité soumises pour la certification (KYC) :
 *  - format du numéro (NPI béninois sur 10 chiffres pour la CIP et la carte biométrique) ;
 *  - validité (date d'expiration non dépassée, dates cohérentes) ;
 *  - anti-doublon : un même numéro de pièce ne certifie qu'UN seul compte.
 *
 * Vérification auprès de l'ANIP (Bénin) : aucun accès n'est configuré (ni contrat, ni clé, ni
 * URL d'API). Le jour où l'ANIP fournit un accès, l'appel se branche après
 * `validateKycDocument` (numéro déjà normalisé et au bon format), avant l'enregistrement.
 */

export type KycDocumentError =
  | 'KYC_ID_NUMBER_REQUIRED'
  | 'KYC_ID_NUMBER_FORMAT'
  | 'KYC_NPI_FORMAT'
  | 'KYC_EXPIRY_INVALID'
  | 'KYC_DOCUMENT_EXPIRED'
  | 'KYC_BIRTHDATE_INVALID'

/** Message (français) renvoyé avec chaque code ; l'app affiche sa propre traduction du code */
export const KYC_DOCUMENT_ERROR_MESSAGES: Record<KycDocumentError | 'KYC_DOCUMENT_ALREADY_USED', string> = {
  KYC_ID_NUMBER_REQUIRED: 'Le numéro de la pièce est obligatoire.',
  KYC_ID_NUMBER_FORMAT: 'Le numéro de la pièce est invalide.',
  KYC_NPI_FORMAT: 'Le NPI doit comporter exactement 10 chiffres.',
  KYC_EXPIRY_INVALID: "La date d'expiration de la pièce est invalide ou incohérente.",
  KYC_DOCUMENT_EXPIRED: 'Cette pièce est expirée. Utilisez une pièce en cours de validité.',
  KYC_BIRTHDATE_INVALID: 'La date de naissance est invalide.',
  KYC_DOCUMENT_ALREADY_USED: 'Cette pièce est déjà utilisée pour certifier un autre compte.',
}

const KYC_DOCUMENT_TYPES: readonly KycDocumentType[] = ['CIP', 'CARTE_BIOMETRIQUE', 'CARTE_IDENTITE_NATIONALE', 'PASSEPORT', 'PERMIS_CONDUIRE']
export function isKycDocumentType(value: string): value is KycDocumentType {
  return (KYC_DOCUMENT_TYPES as readonly string[]).includes(value)
}

/** Pièces béninoises portant le NPI (Numéro Personnel d'Identification, 10 chiffres) */
const NPI_DOCUMENTS: ReadonlySet<KycDocumentType> = new Set<KycDocumentType>(['CIP', 'CARTE_BIOMETRIQUE'])
const NPI_PATTERN = /^\d{10}$/
/** Autres pièces (passeport, CNI, permis, y compris étrangers) : lettres et chiffres */
const GENERIC_ID_PATTERN = /^[A-Z0-9]{5,20}$/
/** Durée de validité maximale plausible d'une pièce (au-delà : date incohérente) */
const MAX_VALIDITY_YEARS = 20
/** Âge maximal plausible */
const MAX_AGE_YEARS = 120

/** Numéro comparable : majuscules, sans espaces, tirets, points ni barres */
export function normalizeKycIdNumber(raw: string | null | undefined): string {
  return (raw ?? '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/** Date AAAA-MM-JJ stricte (jour calendaire existant), sinon null */
function parseDay(value: string | null | undefined): Date | null {
  const v = (value ?? '').trim().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null
  const d = new Date(`${v}T00:00:00.000Z`)
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : d
}

const addYears = (d: Date, years: number) => {
  const c = new Date(d)
  c.setUTCFullYear(c.getUTCFullYear() + years)
  return c
}

export interface ValidatedKycDocument {
  idKey: string
  expiresAt: Date | null
}

/**
 * Valide numéro, date de naissance et date d'expiration d'une soumission.
 * `expiryDate` reste facultative côté serveur (anciennes versions de l'app qui ne l'envoient pas) :
 * l'admin voit alors « non renseignée ».
 */
export function validateKycDocument(input: {
  documentType: KycDocumentType
  idNumber: string | null | undefined
  birthDate?: string | null
  expiryDate?: string | null
  now?: Date
}): { ok: true; value: ValidatedKycDocument } | { ok: false; code: KycDocumentError } {
  const now = input.now ?? new Date()
  const idKey = normalizeKycIdNumber(input.idNumber)
  if (!idKey) return { ok: false, code: 'KYC_ID_NUMBER_REQUIRED' }
  if (NPI_DOCUMENTS.has(input.documentType)) {
    if (!NPI_PATTERN.test(idKey)) return { ok: false, code: 'KYC_NPI_FORMAT' }
  } else if (!GENERIC_ID_PATTERN.test(idKey)) {
    return { ok: false, code: 'KYC_ID_NUMBER_FORMAT' }
  }

  const today = parseDay(eventDayKey(now)) ?? now
  let birth: Date | null = null
  if (input.birthDate) {
    birth = parseDay(input.birthDate)
    if (!birth || birth >= today || birth < addYears(today, -MAX_AGE_YEARS)) return { ok: false, code: 'KYC_BIRTHDATE_INVALID' }
  }

  let expiresAt: Date | null = null
  if (input.expiryDate && input.expiryDate.trim()) {
    expiresAt = parseDay(input.expiryDate)
    if (!expiresAt) return { ok: false, code: 'KYC_EXPIRY_INVALID' }
    if (expiresAt > addYears(today, MAX_VALIDITY_YEARS) || (birth && expiresAt <= birth)) {
      return { ok: false, code: 'KYC_EXPIRY_INVALID' }
    }
    if (expiresAt < today) return { ok: false, code: 'KYC_DOCUMENT_EXPIRED' }
  }
  return { ok: true, value: { idKey, expiresAt } }
}

/** Pièce expirée à ce jour (date renseignée uniquement) */
export function isKycDocumentExpired(expiresAt: Date | null | undefined, now: Date = new Date()): boolean {
  if (!expiresAt) return false
  const today = eventDayKey(now)
  return expiresAt.toISOString().slice(0, 10) < today
}

export interface KycDuplicate {
  userId: string
  displayName: string
  username: string
  kycStatus: string | null
}

/**
 * Autres comptes ayant soumis le MÊME numéro de pièce (toutes pièces confondues : le NPI figure
 * sur la CIP comme sur la carte biométrique). Les dossiers jamais soumis sont ignorés.
 */
export async function findKycDuplicates(prisma: PrismaClient, userId: string, idKey: string): Promise<KycDuplicate[]> {
  if (!idKey) return []
  const rows = await prisma.profile.findMany({
    where: { kycIdKey: idKey, userId: { not: userId }, kycSubmittedAt: { not: null } },
    select: { userId: true, displayName: true, username: true, kycStatus: true },
    orderBy: { kycSubmittedAt: 'asc' },
    take: 20,
  })
  return rows
}
