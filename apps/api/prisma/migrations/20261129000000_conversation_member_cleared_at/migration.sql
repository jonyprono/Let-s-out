-- « Effacer la discussion » : effacement de l'historique pour un membre seulement
-- (les autres membres gardent tous leurs messages). Migration IDEMPOTENTE et purement additive.
ALTER TABLE "conversation_members" ADD COLUMN IF NOT EXISTS "clearedAt" TIMESTAMP(3);
