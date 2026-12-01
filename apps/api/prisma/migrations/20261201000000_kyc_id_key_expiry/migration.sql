-- KYC : anti-doublon du numéro de pièce entre comptes + date d'expiration de la pièce.
-- Migration IDEMPOTENTE et purement additive (aucune donnée supprimée ni modifiée hors des
-- nouvelles colonnes).
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "kycIdKey" TEXT;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "kycIdExpiresAt" TIMESTAMP(3);

-- Numéros déjà soumis : même normalisation que l'API (majuscules, lettres et chiffres seulement)
UPDATE "profiles"
SET "kycIdKey" = NULLIF(regexp_replace(upper("kycIdNumber"), '[^A-Z0-9]', '', 'g'), '')
WHERE "kycIdNumber" IS NOT NULL AND "kycIdKey" IS NULL;

CREATE INDEX IF NOT EXISTS "profiles_kycIdKey_idx" ON "profiles"("kycIdKey");
