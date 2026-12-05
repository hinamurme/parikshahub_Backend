-- Offline centres send attendance late and out of order. "recordedAt" is the
-- time the centre took the attendance (not when we received it); the newest
-- recordedAt wins, whatever order the uploads arrive in.
ALTER TABLE "scanning"."Attendance" ADD COLUMN "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "scanning"."Attendance" SET "recordedAt" = "markedAt";
