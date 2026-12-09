-- Contrôle d'entrée : moyen utilisé pour valider le billet ('QR' = QR scanné, 'CODE' = code court saisi)
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "checkInMethod" TEXT;
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "checkInMethod" TEXT;
