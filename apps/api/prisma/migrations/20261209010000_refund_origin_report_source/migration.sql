-- Demandes de remboursement : origine (participant, départ volontaire, retrait par l'organisateur) et auteur
ALTER TABLE "participant_refund_requests" ADD COLUMN IF NOT EXISTS "origin" TEXT NOT NULL DEFAULT 'PARTICIPANT';
ALTER TABLE "participant_refund_requests" ADD COLUMN IF NOT EXISTS "initiatorId" TEXT;
-- Signalements : écran d'origine (PROFILE, CHAT, GROUP, RADAR, EVENT)
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "source" TEXT;
