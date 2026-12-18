-- Allow a targeted rollout without advancing Drizzle past pending 0129 and 0130.
ALTER TABLE "auth_accounts" ADD COLUMN IF NOT EXISTS "can_manage_dtr_corrections" boolean DEFAULT false NOT NULL;
