-- Plans owners pick for nothing until PLANS_FREE_UNTIL (plans/plans.ts).
ALTER TABLE "workspaces" ADD COLUMN "plan_offer" BOOLEAN NOT NULL DEFAULT false;
