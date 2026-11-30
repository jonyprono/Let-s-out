import type { Prisma, PrismaClient } from '@prisma/client'

/**
 * Code d'un lien de partage `/event/join/<code>` → événement.
 *
 * - Événement PRIVÉ : uniquement son code exact (`joinCode`, 10 caractères).
 * - Événement PUBLIC : le lien porte le DÉBUT de son identifiant (ShareModal), résolu ici par
 *   préfixe, sans tenir compte de la casse. Un événement privé ne se trouve jamais par préfixe
 *   d'identifiant (sinon le lien /events/<id> permettrait de le rejoindre sans code).
 *
 * Utilisé par la page « rejoindre » ET par l'aperçu WhatsApp / réseaux sociaux : les deux
 * désignent toujours le même événement. Plusieurs correspondances (ancien code court) : le
 * plus récent, de façon déterministe.
 */
export async function findEventByShareCode<S extends Prisma.EventSelect>(
  prisma: PrismaClient,
  code: string,
  select: S,
): Promise<Prisma.EventGetPayload<{ select: S }> | null> {
  const clean = code.trim()
  if (!clean) return null
  const byJoinCode = await prisma.event.findFirst({ where: { joinCode: clean.toUpperCase() }, select })
  if (byJoinCode) return byJoinCode
  return prisma.event.findFirst({
    where: { isPrivate: false, id: { startsWith: clean, mode: 'insensitive' } },
    orderBy: { createdAt: 'desc' },
    select,
  })
}
