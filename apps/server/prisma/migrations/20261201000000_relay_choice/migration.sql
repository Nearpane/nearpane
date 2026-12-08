-- The TURN relay a person chose (account setting); null: the nearest.
ALTER TABLE "users" ADD COLUMN "relay" TEXT;
