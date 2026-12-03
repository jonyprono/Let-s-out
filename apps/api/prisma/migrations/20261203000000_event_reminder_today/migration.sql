-- Rappel « C'est aujourd'hui ! » envoyé le jour même de l'événement aux participants confirmés
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "reminderTodaySent" BOOLEAN NOT NULL DEFAULT false;
