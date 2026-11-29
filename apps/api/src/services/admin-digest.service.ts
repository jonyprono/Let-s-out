/**
 * Dossiers en attente (compteurs du tableau de bord) et résumé quotidien par e-mail des admins.
 *
 * Variables d'environnement :
 *   ADMIN_DIGEST_EMAIL  — destinataire(s) du résumé (plusieurs adresses séparées par des virgules)
 *   ADMIN_DIGEST_HOUR   — heure d'envoi, heure du Bénin (UTC+1), 7 par défaut
 *   RESEND_API_KEY      — envoi des e-mails (déjà utilisé par l'app)
 */
import type { PrismaClient } from '@prisma/client'
import { emailFromGeneral } from './email-senders'
import { ACTIVE_PAYOUT_STATUSES } from './payout-engine.service'

export interface PendingCounts {
  kyc: number
  charities: number
  pageVerifications: number
  reports: number
  payouts: number
}

/** Un dossier KYC n'est « en attente » que s'il a réellement été envoyé (pending est aussi la valeur par défaut). */
const KYC_PENDING = { kycStatus: 'pending', kycSubmittedAt: { not: null } } as const

export async function getPendingCounts(prisma: PrismaClient): Promise<PendingCounts> {
  const [kyc, charities, pageVerifications, reports, payouts] = await Promise.all([
    prisma.profile.count({ where: KYC_PENDING }),
    prisma.partnerOrg.count({ where: { kycStatus: 'PENDING' } }),
    prisma.pageVerificationRequest.count({ where: { status: 'PENDING' } }),
    prisma.report.count({ where: { status: 'PENDING' } }),
    prisma.eventPayoutRequest.count({ where: { status: { in: ACTIVE_PAYOUT_STATUSES } } }),
  ])
  return { kyc, charities, pageVerifications, reports, payouts }
}

// ── Résumé quotidien ──────────────────────────────────────────────────────────

/** Fuseau du Bénin : UTC+1 toute l'année (pas d'heure d'été). */
const BENIN_OFFSET_MS = 60 * 60_000

export function digestHour(): number {
  const h = Number(process.env.ADMIN_DIGEST_HOUR)
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 7
}

/** Date du jour au Bénin (AAAA-MM-JJ) et heure locale. */
export function beninNow(now = new Date()): { day: string; hour: number } {
  const local = new Date(now.getTime() + BENIN_OFFSET_MS)
  return { day: local.toISOString().slice(0, 10), hour: local.getUTCHours() }
}

export interface DailyDigest {
  since: Date
  newUsers: number
  eventsCreated: number
  paymentsCount: number
  paymentsTotal: number
  pending: PendingCounts
  /** Ancienneté (heures) du plus vieux dossier en attente, par catégorie */
  oldestHours: Partial<Record<keyof PendingCounts, number>>
}

const hoursSince = (d: Date | null | undefined, now: number) => (d ? Math.floor((now - d.getTime()) / 3_600_000) : undefined)

export async function buildDailyDigest(prisma: PrismaClient, now = new Date()): Promise<DailyDigest> {
  const since = new Date(now.getTime() - 24 * 3_600_000)
  const t = now.getTime()
  const [newUsers, eventsCreated, payments, pending, oldestKyc, oldestOrg, oldestPage, oldestReport, oldestPayout] = await Promise.all([
    prisma.user.count({ where: { createdAt: { gte: since } } }),
    prisma.event.count({ where: { createdAt: { gte: since } } }),
    prisma.payment.aggregate({ where: { status: 'SUCCEEDED', createdAt: { gte: since } }, _count: true, _sum: { amount: true } }),
    getPendingCounts(prisma),
    prisma.profile.findFirst({ where: KYC_PENDING, orderBy: { kycSubmittedAt: 'asc' }, select: { kycSubmittedAt: true } }),
    prisma.partnerOrg.findFirst({ where: { kycStatus: 'PENDING' }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    prisma.pageVerificationRequest.findFirst({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    prisma.report.findFirst({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    prisma.eventPayoutRequest.findFirst({ where: { status: { in: ACTIVE_PAYOUT_STATUSES } }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
  ])
  return {
    since,
    newUsers,
    eventsCreated,
    paymentsCount: payments._count,
    paymentsTotal: payments._sum.amount ?? 0,
    pending,
    oldestHours: {
      kyc: hoursSince(oldestKyc?.kycSubmittedAt, t),
      charities: hoursSince(oldestOrg?.createdAt, t),
      pageVerifications: hoursSince(oldestPage?.createdAt, t),
      reports: hoursSince(oldestReport?.createdAt, t),
      payouts: hoursSince(oldestPayout?.createdAt, t),
    },
  }
}

const PENDING_LABELS: Record<keyof PendingCounts, { label: string; path: string }> = {
  kyc: { label: 'Dossiers KYC', path: '/admin/kyc' },
  charities: { label: "Demandes d'agrément d'ONG", path: '/admin/charities' },
  pageVerifications: { label: 'Certifications de pages', path: '/admin/page-verifications' },
  reports: { label: 'Signalements', path: '/admin' },
  payouts: { label: 'Déblocages de cagnotte', path: '/admin/payouts' },
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
// Heures jusqu'à 48 h (plus précis pour réagir), jours au-delà
const age = (h: number | undefined) => (h === undefined ? '' : h < 48 ? ` — le plus ancien depuis ${h} h` : ` — le plus ancien depuis ${Math.floor(h / 24)} j`)

/** E-mail HTML du résumé (exporté pour les tests). */
export function renderDigestEmail(d: DailyDigest, appUrl: string): { subject: string; html: string } {
  const totalPending = Object.values(d.pending).reduce((a, b) => a + b, 0)
  const fcfa = Math.round(d.paymentsTotal).toLocaleString('fr-FR')
  const rows = (Object.keys(PENDING_LABELS) as (keyof PendingCounts)[]).map((k) => {
    const n = d.pending[k]
    const color = n > 0 ? '#FF7A00' : '#6b7280'
    return `<tr><td style="padding:6px 0">${esc(PENDING_LABELS[k].label)}${n > 0 ? esc(age(d.oldestHours[k])) : ''}</td>`
      + `<td style="padding:6px 0;text-align:right;font-weight:700;color:${color}">`
      + (n > 0 ? `<a href="${esc(appUrl + PENDING_LABELS[k].path)}" style="color:${color}">${n}</a>` : '0')
      + '</td></tr>'
  }).join('')
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#1B1818">
  <h2 style="color:#FF7A00;margin-bottom:4px">Let's Out — résumé des dernières 24 h</h2>
  <p style="color:#6b7280;margin-top:0">${totalPending > 0 ? `<b>${totalPending}</b> dossier(s) à traiter.` : 'Aucun dossier en attente.'}</p>
  <h3>Activité</h3>
  <table style="width:100%;border-collapse:collapse">
    <tr><td style="padding:6px 0">Nouveaux inscrits</td><td style="text-align:right;font-weight:700">${d.newUsers}</td></tr>
    <tr><td style="padding:6px 0">Événements créés</td><td style="text-align:right;font-weight:700">${d.eventsCreated}</td></tr>
    <tr><td style="padding:6px 0">Paiements réussis</td><td style="text-align:right;font-weight:700">${d.paymentsCount} (${fcfa} F CFA)</td></tr>
  </table>
  <h3>À traiter</h3>
  <table style="width:100%;border-collapse:collapse">${rows}</table>
  <p style="margin-top:24px"><a href="${esc(appUrl + '/admin')}" style="background:#FF7A00;color:#fff;padding:10px 18px;border-radius:20px;text-decoration:none">Ouvrir le tableau de bord</a></p>
</div>`
  return { subject: `Let's Out — ${totalPending} dossier(s) à traiter · résumé quotidien`, html }
}

/** Envoie le résumé à ADMIN_DIGEST_EMAIL. Ne lève jamais d'erreur ; résout true si envoyé. */
export async function sendDailyDigest(prisma: PrismaClient): Promise<boolean> {
  const to = (process.env.ADMIN_DIGEST_EMAIL || '').split(',').map((s) => s.trim()).filter(Boolean)
  if (to.length === 0 || !process.env.RESEND_API_KEY) return false
  try {
    const digest = await buildDailyDigest(prisma)
    const appUrl = (process.env.PUBLIC_APP_URL || 'https://letsout.app').replace(/\/$/, '')
    const { subject, html } = renderDigestEmail(digest, appUrl)
    const { Resend } = await import('resend')
    const resend = new Resend(process.env.RESEND_API_KEY)
    // resend 1.x : renvoie { id } et lève une erreur en cas d'échec
    const sent = await resend.emails.send({ from: emailFromGeneral(), to, subject, html })
    return !!sent?.id
  } catch (e) {
    console.warn('[AdminDigest] Envoi impossible:', (e as Error)?.message)
    return false
  }
}
