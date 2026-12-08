-- Plans and the relay as a paid fallback (plans/plans.ts).
ALTER TABLE "workspaces" ADD COLUMN "plan" TEXT NOT NULL DEFAULT 'free',
ADD COLUMN "relay" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "connections" ADD COLUMN "path" TEXT,
ADD COLUMN "bytes" BIGINT NOT NULL DEFAULT 0;

CREATE TABLE "relay_usage" (
    "workspace_id" UUID NOT NULL,
    "month" DATE NOT NULL,
    "bytes" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "relay_usage_pkey" PRIMARY KEY ("workspace_id","month")
);

ALTER TABLE "relay_usage" ADD CONSTRAINT "relay_usage_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
