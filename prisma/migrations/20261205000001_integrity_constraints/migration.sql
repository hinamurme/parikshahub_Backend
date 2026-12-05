-- Integrity rules that Prisma's schema language cannot express.

-- Only ONE accepted answer sheet per candidate (roll number) per exam,
-- so the same candidate can never be scored twice.
CREATE UNIQUE INDEX "AnswerSheet_one_accepted_per_roll"
  ON "scanning"."AnswerSheet" ("examId", "rollNumber")
  WHERE "status" = 'ACCEPTED';

-- Sensible ranges.
ALTER TABLE "application"."CandidatePreference"
  ADD CONSTRAINT "CandidatePreference_order_range" CHECK ("preferenceOrder" BETWEEN 1 AND 3);

ALTER TABLE "exam"."CentreCapacity"
  ADD CONSTRAINT "CentreCapacity_seats_valid"
  CHECK ("totalSeats" >= 0 AND "groundFloorSeats" >= 0 AND "groundFloorSeats" <= "totalSeats");

ALTER TABLE "exam"."SeatAllocation"
  ADD CONSTRAINT "SeatAllocation_seat_positive" CHECK ("seatNumber" IS NULL OR "seatNumber" >= 1);

ALTER TABLE "payment"."Payment" ADD CONSTRAINT "Payment_amount_non_negative" CHECK ("amountPaise" >= 0);
ALTER TABLE "payment"."Refund" ADD CONSTRAINT "Refund_amount_positive" CHECK ("amountPaise" > 0);

-- Centre capacity can never be exceeded: a seat number must lie within the
-- capacity row's totalSeats. Combined with UNIQUE (capacityId, seatNumber)
-- this caps every centre/shift at exactly totalSeats candidates.
CREATE FUNCTION "exam".enforce_seat_within_capacity() RETURNS trigger AS $$
DECLARE
  seats INTEGER;
BEGIN
  IF NEW."capacityId" IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT "totalSeats" INTO seats FROM "exam"."CentreCapacity" WHERE id = NEW."capacityId";
  IF NEW."seatNumber" IS NULL OR NEW."seatNumber" > seats THEN
    RAISE EXCEPTION 'Seat % exceeds centre capacity % (capacity %)', NEW."seatNumber", seats, NEW."capacityId"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "SeatAllocation_capacity_guard"
  BEFORE INSERT OR UPDATE OF "capacityId", "seatNumber" ON "exam"."SeatAllocation"
  FOR EACH ROW EXECUTE FUNCTION "exam".enforce_seat_within_capacity();
