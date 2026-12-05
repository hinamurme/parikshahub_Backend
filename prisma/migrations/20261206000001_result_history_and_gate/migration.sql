-- Which key status produced each mark (publication needs FINAL everywhere).
ALTER TABLE "result"."Result" ADD COLUMN "answerKeyStatus" TEXT;

-- Immutable inputs of every revision: the exact marks it was built from.
-- Lets a deleted merit list be rebuilt and every rank be traced back to its
-- score (sheet), answer key version and normalisation version.
CREATE TABLE "result"."RevisionInput" (
    "revisionId" TEXT NOT NULL,
    "rollNumber" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "candidateName" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "dateOfBirth" DATE NOT NULL,
    "applicationSubmittedAt" TIMESTAMP(3) NOT NULL,
    "shiftId" TEXT NOT NULL,
    "rawScore" DECIMAL(8,2) NOT NULL,
    "correctCount" INTEGER,
    "wrongCount" INTEGER,
    "scoreId" TEXT,
    "answerKeyVersionId" TEXT,
    "answerKeyStatus" TEXT,
    CONSTRAINT "RevisionInput_pkey" PRIMARY KEY ("revisionId", "rollNumber"),
    CONSTRAINT "RevisionInput_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "result"."ResultRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- Result service's own view of every answer sheet, built from scanning and
-- scoring events. Timestamps only ever move forward (GREATEST), so events can
-- arrive late or out of order.
CREATE TABLE "result"."SheetTracking" (
    "answerSheetId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "rollNumber" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "scoredAt" TIMESTAMP(3),
    "reviewOpenedAt" TIMESTAMP(3),
    "reviewClosedAt" TIMESTAMP(3),
    "rejectedAt" TIMESTAMP(3),
    CONSTRAINT "SheetTracking_pkey" PRIMARY KEY ("answerSheetId")
);
CREATE INDEX "SheetTracking_examId_idx" ON "result"."SheetTracking"("examId");
