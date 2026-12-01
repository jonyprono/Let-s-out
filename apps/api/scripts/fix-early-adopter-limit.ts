/**
 * Badge Early Adopter : retire le badge aux comptes qui ne font PAS partie des N premiers inscrits
 * (EARLY_ADOPTER_LIMIT, 100 par défaut). Avant la correction, la règle en base (« ancienneté ≥ 0 »)
 * l'attribuait à tout utilisateur qui déclenchait l'évaluation de ses badges.
 *
 * Simulation par défaut (aucune écriture) :
 *   pnpm --filter @letsout/api exec tsx scripts/fix-early-adopter-limit.ts
 * Application réelle (supprime uniquement les lignes UserBadge concernées) :
 *   pnpm --filter @letsout/api exec tsx scripts/fix-early-adopter-limit.ts --apply
 */
import { PrismaClient } from '@prisma/client'
import { earlyAdopterLimit, isEarlyAdopterBadge } from '../src/services/badge.service'

const prisma = new PrismaClient()

async function main() {
  const apply = process.argv.includes('--apply')
  const limit = earlyAdopterLimit()
  const badges = (await prisma.badge.findMany({ select: { id: true, name: true, conditionsLogic: true } }))
    .filter(isEarlyAdopterBadge)
  if (badges.length === 0) {
    console.log('Aucun badge Early Adopter en base : rien à faire.')
    return
  }

  // Les N premiers comptes créés (même ordre que signupRank : date puis identifiant)
  const firstUsers = await prisma.user.findMany({
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: limit,
    select: { id: true },
  })
  const allowed = new Set(firstUsers.map((u) => u.id))

  for (const badge of badges) {
    const holders = await prisma.userBadge.findMany({ where: { badgeId: badge.id }, select: { id: true, userId: true } })
    const toRemove = holders.filter((h) => !allowed.has(h.userId))
    console.log(`${badge.name} : ${holders.length} détenteur(s), ${toRemove.length} hors des ${limit} premiers inscrits.`)
    if (apply && toRemove.length > 0) {
      const { count } = await prisma.userBadge.deleteMany({ where: { id: { in: toRemove.map((h) => h.id) } } })
      console.log(`  → ${count} attribution(s) retirée(s).`)
    }
  }
  if (!apply) console.log('Simulation uniquement. Relancer avec --apply pour retirer ces attributions.')
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
