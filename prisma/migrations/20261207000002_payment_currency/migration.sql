ALTER TABLE "payment"."Payment"
  ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'INR';

ALTER TABLE "payment"."PaymentAttempt"
  ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'INR';
