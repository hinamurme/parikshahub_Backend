ALTER TYPE "payment"."RefundStatus" ADD VALUE 'DEAD_LETTER';

ALTER TABLE "payment"."Refund"
  ADD COLUMN "attemptCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "nextAttemptAt" TIMESTAMP(3);

CREATE INDEX "Refund_status_nextAttemptAt_idx"
  ON "payment"."Refund"("status", "nextAttemptAt");
