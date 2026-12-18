-- TURN relays that announce themselves with heartbeats (relays/).
CREATE TABLE "relays" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "region" TEXT NOT NULL DEFAULT '',
    "urls" TEXT[],
    "last_seen" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "relays_pkey" PRIMARY KEY ("id")
);
