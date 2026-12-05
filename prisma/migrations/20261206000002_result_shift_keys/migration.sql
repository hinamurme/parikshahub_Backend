-- Current FINAL answer key per shift, as announced by the scoring service.
-- A revision can only be published when every mark used its shift's current
-- final key (last year: a revised key reached two shifts but not the third).
CREATE TABLE "result"."ShiftKey" (
    "examId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "answerKeyVersionId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    CONSTRAINT "ShiftKey_pkey" PRIMARY KEY ("examId", "shiftId")
);
