-- Emails before plans picked for nothing end (plans/plan-reminder.service.ts).
ALTER TABLE "users" ADD COLUMN "plan_reminded" TEXT;
